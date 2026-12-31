package com.baixador.salvar;

import android.app.AlertDialog;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapRegionDecoder;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.LruCache;
import android.view.Choreographer;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * Leitor nativo dos capítulos baixados (RecyclerView por cima da WebView).
 *
 * O app (proto-nativo.js) decide tudo o que é guardado: posição, lido, idioma, capítulo vizinho. Aqui só se desenha e se
 * avisa o que aconteceu (evento "leitor"). Os textos traduzidos chegam prontos como imagens transparentes, uma por fala,
 * desenhadas pelo mesmo código do leitor da WebView já na largura desta tela; cada faixa da lista é composta uma vez
 * (página + limpeza + falas), então rolar é só exibir bitmaps.
 */
@CapacitorPlugin(name = "LeitorNativo")
public class LeitorNativoPlugin extends Plugin {

    private static final class Fala {
        final File arquivo;
        final int x, y, largura, altura;   // pixels da tela, a partir do alto da própria página

        Fala(File arquivo, int x, int y, int largura, int altura) {
            this.arquivo = arquivo; this.x = x; this.y = y; this.largura = largura; this.altura = altura;
        }
    }

    private static final class Pagina {
        File arquivo, limpeza;
        final List<Fala> falas = new ArrayList<>();
    }

    private final Handler principal = new Handler(Looper.getMainLooper());

    // thread do plugin
    private int contador, sprites;
    private volatile int sessao;           // 0 = fechado
    private Cofre cofre;

    // thread da tela
    private FrameLayout tela;
    private LinearLayout barra;
    private TextView titulo, aviso, numeroCap, bolha;
    private Button anterior, proximo, idioma;
    private RecyclerView lista;
    private Barra progresso;
    private OnBackPressedCallback voltar;
    private ExecutorService decodificadores;
    private LruCache<String, Bitmap> cache;
    private Paginas adaptador;
    private JSONArray capitulos = new JSONArray();
    private String nome = "", idAnterior, idProximo;
    private boolean original, controles;
    private int larguraLista;

    private boolean medindo;
    private long ultimoQuadro, tempoRolando;
    private int quadros, lentos25, lentos50;
    private final Choreographer.FrameCallback medidor = new Choreographer.FrameCallback() {
        @Override
        public void doFrame(long agora) {
            if (!medindo) return;
            if (ultimoQuadro != 0) {
                long ns = agora - ultimoQuadro;
                tempoRolando += ns; quadros++;
                if (ns > 25_000_000L) lentos25++;
                if (ns > 50_000_000L) lentos50++;
            }
            ultimoQuadro = agora;
            Choreographer.getInstance().postFrameCallback(this);
        }
    };

    @Override
    public void load() {
        cofre = new Cofre(new File(getContext().getFilesDir(), "biblioteca"));
        apagar(temporarios());
    }

    private File temporarios() { return new File(getContext().getCacheDir(), "leitor-nativo"); }

    private static void apagar(File f) {
        File[] filhos = f.listFiles();
        if (filhos != null) for (File x : filhos) apagar(x);
        f.delete();
    }

    /** Mostra a tela de espera. Devolve a largura em pixels em que o app deve desenhar as falas. */
    @PluginMethod
    public void preparar(PluginCall call) {
        final String rotulo = call.getString("titulo", "");
        final int minha = ++contador;
        apagar(temporarios());
        sprites = 0;
        if (!new File(temporarios(), String.valueOf(minha)).mkdirs()) { call.reject("sem espaço para os arquivos temporários"); return; }
        sessao = minha;
        getActivity().runOnUiThread(() -> {
            removerTela();
            nome = rotulo;
            montarTela();
            int largura = getActivity().findViewById(android.R.id.content).getWidth();
            if (largura <= 0) largura = getContext().getResources().getDisplayMetrics().widthPixels;
            call.resolve(new JSObject().put("sessao", minha).put("largura", largura));
        });
    }

    /** Uma fala desenhada (PNG transparente). Devolve o número dela. */
    @PluginMethod
    public void fala(PluginCall call) {
        final int s = call.getInt("sessao", -1);
        final String dados = call.getString("base64");
        if (s != sessao || dados == null) { call.reject("fechado"); return; }
        try (FileOutputStream saida = new FileOutputStream(arquivoDaFala(s, sprites))) {
            saida.write(Base64.decode(dados, Base64.DEFAULT));
        } catch (IOException | IllegalArgumentException e) {
            call.reject("não consegui gravar o texto traduzido");
            return;
        }
        call.resolve(new JSObject().put("numero", sprites++));
    }

    private File arquivoDaFala(int s, int n) { return new File(new File(temporarios(), String.valueOf(s)), String.valueOf(n)); }

    /** Recebe o capítulo pronto e abre no ponto salvo. */
    @PluginMethod
    public void mostrar(PluginCall call) {
        final int s = call.getInt("sessao", -1);
        if (s != sessao) { call.reject("fechado"); return; }
        final List<Pagina> paginas = new ArrayList<>();
        final List<int[]> tamanhos = new ArrayList<>();
        final JSONObject d = call.getData();
        int ruins = 0;
        try {
            JSONArray l = d.getJSONArray("paginas");
            String pasta = d.getString("pasta");
            for (int i = 0; i < l.length(); i++) {
                JSONObject o = l.getJSONObject(i);
                Pagina p = new Pagina();
                p.arquivo = cofre.caminho(pasta, o.getString("arquivo"));
                if (!o.isNull("limpeza")) p.limpeza = cofre.caminho(pasta, o.getString("limpeza"));
                JSONArray falas = o.getJSONArray("falas");
                for (int k = 0; k < falas.length(); k++) {
                    JSONObject f = falas.getJSONObject(k);
                    p.falas.add(new Fala(arquivoDaFala(s, f.getInt("numero")), f.getInt("x"), f.getInt("y"), f.getInt("w"), f.getInt("h")));
                }
                BitmapFactory.Options b = new BitmapFactory.Options();
                b.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(p.arquivo.getPath(), b);
                if (b.outWidth <= 0 || b.outHeight <= 0) { ruins++; tamanhos.add(new int[] { 1000, 1000 }); }   // mantém a numeração das páginas
                else tamanhos.add(new int[] { b.outWidth, b.outHeight });
                paginas.add(p);
            }
        } catch (JSONException | IOException e) {
            call.reject("capítulo inválido: " + e.getMessage());
            return;
        }
        final int falhas = ruins;
        getActivity().runOnUiThread(() -> {
            if (s != sessao || lista == null) { call.reject("fechado"); return; }
            capitulos = d.optJSONArray("capitulos");
            if (capitulos == null) capitulos = new JSONArray();
            idAnterior = d.isNull("anterior") ? null : d.optString("anterior", null);
            idProximo = d.isNull("proximo") ? null : d.optString("proximo", null);
            original = d.optBoolean("original");
            numeroCap.setText(d.optString("numero"));
            anterior.setEnabled(idAnterior != null);
            proximo.setEnabled(idProximo != null);
            idioma.setEnabled(d.optBoolean("traduzido"));
            rotularIdioma();
            adaptador = new Paginas(paginas, tamanhos);
            larguraLista = lista.getWidth() > 0 ? lista.getWidth() : d.optInt("largura");
            adaptador.medir(larguraLista);
            lista.setAdapter(adaptador);
            aviso.setVisibility(falhas > 0 || paginas.isEmpty() ? View.VISIBLE : View.GONE);
            aviso.setText(falhas + " página(s) não abriram.");
            final int p = d.optInt("p", 1);
            final double f = d.optDouble("f", 0);
            final int indice = d.optInt("indice", -1);
            lista.post(() -> {
                if (s != sessao || lista == null) return;
                if (p > 1 || f > 0.02) irPara(adaptador.layout.rolagemPara(p, f, lista.getHeight()));
                else if (indice > 0 && indice < adaptador.layout.topos.length) irPara(adaptador.layout.topos[indice]);
            });
            call.resolve();
        });
    }

    @PluginMethod
    public void fechar(PluginCall call) {
        getActivity().runOnUiThread(() -> { fecharTela(); call.resolve(); });
    }

    /* ---------- tela ---------- */

    private int dp(int v) { return Math.round(v * getContext().getResources().getDisplayMetrics().density); }

    private TextView texto(float sp) {
        TextView t = new TextView(getContext());
        t.setTextColor(Color.WHITE);
        t.setTextSize(sp);
        return t;
    }

    private Button botao(String rotulo, String descricao, View.OnClickListener acao) {
        Button b = new Button(getContext());
        b.setText(rotulo);
        b.setContentDescription(descricao);
        b.setMinWidth(dp(48));
        b.setMinimumWidth(dp(48));
        b.setOnClickListener(acao);
        return b;
    }

    private void montarTela() {
        tela = new FrameLayout(getContext());
        tela.setBackgroundColor(Color.rgb(16, 21, 28));
        tela.setClickable(true);
        FrameLayout corpo = new FrameLayout(getContext());

        lista = new RecyclerView(getContext());
        LinearLayoutManager gerente = new LinearLayoutManager(getContext()) {
            @Override
            protected void calculateExtraLayoutSpace(RecyclerView.State estado, int[] extra) {
                extra[0] = extra[1] = getHeight();
            }
        };
        lista.setLayoutManager(gerente);
        lista.setItemAnimator(null);
        lista.addOnScrollListener(new RecyclerView.OnScrollListener() {
            @Override
            public void onScrollStateChanged(RecyclerView rv, int estado) {
                medirQuadros(estado != RecyclerView.SCROLL_STATE_IDLE);
                if (estado == RecyclerView.SCROLL_STATE_IDLE) avisarPosicao();
            }

            @Override
            public void onScrolled(RecyclerView rv, int dx, int dy) { atualizarBarra(); }
        });
        // Dois toques com a página parada mostram os controles, como no leitor atual.
        final GestureDetector toques = new GestureDetector(getContext(), new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onSingleTapUp(MotionEvent e) {
                if (e.getX() < dp(20)) progresso.abrir(true);   // como no leitor atual: um toque na beirada abre; arrastar ali só rola
                return false;
            }

            @Override
            public boolean onDoubleTap(MotionEvent e) {
                controles = !controles;
                barra.setVisibility(controles ? View.VISIBLE : View.GONE);
                return true;
            }
        });
        lista.addOnItemTouchListener(new RecyclerView.SimpleOnItemTouchListener() {
            @Override
            public boolean onInterceptTouchEvent(RecyclerView rv, MotionEvent e) {
                if (e.getActionMasked() == MotionEvent.ACTION_DOWN) progresso.abrir(false);   // tocou fora da barra
                if (rv.getScrollState() == RecyclerView.SCROLL_STATE_IDLE) toques.onTouchEvent(e);
                return false;
            }
        });
        lista.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {   // tela girada
            if (adaptador != null && r - l > 0 && r - l != larguraLista) lista.post(() -> {
                if (adaptador == null || lista == null) return;
                larguraLista = lista.getWidth();
                adaptador.medir(larguraLista);
                adaptador.notifyDataSetChanged();
            });
        });

        progresso = new Barra(getContext());
        bolha = texto(13);
        bolha.setBackgroundColor(Color.argb(240, 33, 37, 44));
        bolha.setPadding(dp(10), dp(4), dp(10), dp(4));
        bolha.setVisibility(View.GONE);

        barra = new LinearLayout(getContext());
        barra.setOrientation(LinearLayout.VERTICAL);
        barra.setBackgroundColor(Color.argb(240, 33, 37, 44));
        LinearLayout linha = new LinearLayout(getContext());
        linha.setGravity(Gravity.CENTER_VERTICAL);
        anterior = botao("‹", "Capítulo anterior", v -> navegar(idAnterior));
        proximo = botao("›", "Próximo capítulo", v -> navegar(idProximo));
        numeroCap = texto(14);
        numeroCap.setGravity(Gravity.CENTER);
        idioma = botao("Original", "Alternar entre original e tradução", v -> alternarIdioma());
        linha.addView(botao("✕", "Fechar o leitor", v -> fecharTela()));
        linha.addView(anterior);
        linha.addView(numeroCap, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        linha.addView(proximo);
        linha.addView(botao("☰", "Capítulos da obra", v -> escolherCapitulo()));
        linha.addView(idioma);
        titulo = texto(12);
        titulo.setPadding(dp(12), 0, dp(12), dp(4));
        titulo.setLines(2);
        titulo.setText("Nativo · " + nome);
        barra.addView(linha);
        barra.addView(titulo);
        barra.setVisibility(View.GONE);
        controles = false;

        aviso = texto(16);
        aviso.setText("Preparando…");
        aviso.setGravity(Gravity.CENTER);

        corpo.addView(lista, new FrameLayout.LayoutParams(-1, -1));
        corpo.addView(aviso, new FrameLayout.LayoutParams(-1, -1));
        corpo.addView(progresso, new FrameLayout.LayoutParams(dp(20), -1, Gravity.START));
        corpo.addView(bolha, new FrameLayout.LayoutParams(-2, -2, Gravity.START | Gravity.TOP));
        corpo.addView(barra, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP));
        tela.addView(corpo, new FrameLayout.LayoutParams(-1, -1));

        ViewCompat.setOnApplyWindowInsetsListener(tela, (v, insets) -> {
            Insets i = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return insets;
        });
        ((ViewGroup) getActivity().findViewById(android.R.id.content)).addView(tela, new ViewGroup.LayoutParams(-1, -1));
        ViewCompat.requestApplyInsets(tela);

        voltar = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() { fecharTela(); }
        };
        getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), voltar);

        decodificadores = Executors.newFixedThreadPool(2);
        cache = new LruCache<String, Bitmap>((int) (Runtime.getRuntime().maxMemory() / 4)) {
            @Override
            protected int sizeOf(String k, Bitmap b) { return b.getAllocationByteCount(); }
        };
        tempoRolando = 0; quadros = lentos25 = lentos50 = 0;
    }

    private void medirQuadros(boolean ligar) {
        if (ligar == medindo) return;
        medindo = ligar;
        if (ligar) { ultimoQuadro = 0; Choreographer.getInstance().postFrameCallback(medidor); return; }
        Choreographer.getInstance().removeFrameCallback(medidor);
        if (titulo != null) titulo.setText("Nativo · " + nome + "\nrolagem " + (tempoRolando / 1_000_000_000L) + " s · >25 ms: " + lentos25 + " · >50 ms: " + lentos50);
    }

    /** Pixels da coluna acima do alto da tela. -1 enquanto não há nada desenhado. */
    private int rolagem() {
        if (lista == null || adaptador == null) return -1;
        LinearLayoutManager g = (LinearLayoutManager) lista.getLayoutManager();
        int i = g.findFirstVisibleItemPosition();
        if (i < 0) return -1;
        View v = g.findViewByPosition(i);
        if (v == null) return -1;
        if (i >= adaptador.layout.faixas.size()) return adaptador.layout.total - v.getTop();   // cartão do fim
        return adaptador.layout.faixas.get(i).y - v.getTop();
    }

    private void irPara(int y) {
        if (lista == null || adaptador == null || adaptador.layout.faixas.isEmpty()) return;
        int i = adaptador.layout.faixaEm(y);
        ((LinearLayoutManager) lista.getLayoutManager()).scrollToPositionWithOffset(i, adaptador.layout.faixas.get(i).y - y);
        lista.post(() -> { atualizarBarra(); avisarPosicao(); });
    }

    private void avisarPosicao() {
        int y = rolagem();
        if (y < 0 || (y == 0)) return;   // abrir sem rolar não grava nada
        LayoutLeitura.Posicao p = adaptador.layout.posicao(y, lista.getHeight());
        JSObject o = evento("posicao");
        o.put("p", p.p);
        o.put("n", adaptador.layout.topos.length);
        o.put("f", p.f);
        o.put("indice", p.indice);
        o.put("fim", p.fim);
        notifyListeners("leitor", o);
    }

    private JSObject evento(String tipo) {
        JSObject o = new JSObject();
        o.put("tipo", tipo);
        o.put("sessao", sessao);
        return o;
    }

    private void atualizarBarra() {
        int y = rolagem();
        if (y < 0) return;
        progresso.atual(adaptador.layout.posicao(y, lista.getHeight()).p, adaptador.layout.topos.length);
    }

    private void navegar(String id) {
        if (id == null) return;
        avisarPosicao();
        JSObject o = evento("navegar");
        o.put("id", id);
        notifyListeners("leitor", o);
    }

    private void escolherCapitulo() {
        final int n = capitulos.length();
        if (n == 0) return;
        String[] rotulos = new String[n];
        int atual = 0;
        for (int i = 0; i < n; i++) {
            JSONObject c = capitulos.optJSONObject(i);
            rotulos[i] = c.optString("rotulo");
            if (c.optBoolean("atual")) atual = i;
        }
        new AlertDialog.Builder(getActivity(), android.R.style.Theme_Material_Dialog_Alert)
                .setTitle("Capítulos")
                .setSingleChoiceItems(rotulos, atual, (dialogo, i) -> {
                    dialogo.dismiss();
                    JSONObject c = capitulos.optJSONObject(i);
                    if (c != null && !c.optBoolean("atual")) navegar(c.optString("id"));
                })
                .show();
    }

    private void rotularIdioma() { idioma.setText(original ? "Tradução" : "Original"); }

    private void alternarIdioma() {
        original = !original;
        rotularIdioma();
        if (adaptador != null) adaptador.notifyDataSetChanged();   // mesma altura: a posição não muda
        JSObject o = evento("idioma");
        o.put("original", original);
        notifyListeners("leitor", o);
    }

    private void removerTela() {
        if (tela == null) return;
        medindo = false;
        Choreographer.getInstance().removeFrameCallback(medidor);
        lista.setAdapter(null);
        adaptador = null;
        decodificadores.shutdownNow();
        cache.evictAll();
        voltar.remove();
        ((ViewGroup) tela.getParent()).removeView(tela);
        tela = null; lista = null; titulo = null; aviso = null; voltar = null; decodificadores = null; cache = null;
    }

    private void fecharTela() {
        if (tela == null) return;
        avisarPosicao();
        notifyListeners("leitor", evento("fechado"));
        sessao = 0;
        removerTela();
        final File t = temporarios();
        getBridge().execute(() -> { if (sessao == 0) apagar(t); });
    }

    @Override
    protected void handleOnPause() {
        if (adaptador != null) avisarPosicao();   // saiu do app no meio da leitura
    }

    @Override
    protected void handleOnDestroy() {
        sessao = 0;
        removerTela();
        apagar(temporarios());
    }

    /* ---------- barra de progresso lateral: um trecho por página; tocar ou arrastar leva à página ---------- */

    private final class Barra extends View {
        private final Paint tinta = new Paint();
        private int p = 1, n = 0;
        private boolean aberta;

        Barra(android.content.Context c) { super(c); setContentDescription("Páginas do capítulo"); }

        void atual(int pagina, int total) {
            if (pagina == p && total == n) return;
            p = pagina; n = total;
            invalidate();
        }

        void abrir(boolean sim) {
            if (aberta == sim) return;
            aberta = sim;
            if (!sim) bolha.setVisibility(View.GONE);
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            if (n <= 0) return;
            float passo = (float) getHeight() / n, largura = dp(aberta ? 16 : 3);
            for (int i = 0; i < n; i++) {
                tinta.setColor(i < p - 1 ? Color.argb(200, 34, 211, 238) : i == p - 1 ? Color.rgb(34, 211, 238) : Color.argb(97, 150, 156, 168));
                c.drawRect(0, i * passo, i == p - 1 ? largura + dp(3) : largura, Math.max(i * passo + 1, (i + 1) * passo - 1), tinta);
            }
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            if (adaptador == null || n <= 0 || !aberta) return false;   // fechada: o toque segue para a lista
            int acao = e.getActionMasked();
            boolean tocando = acao == MotionEvent.ACTION_DOWN || acao == MotionEvent.ACTION_MOVE;
            if (acao == MotionEvent.ACTION_DOWN) getParent().requestDisallowInterceptTouchEvent(true);
            if (tocando) {
                int k = Math.max(0, Math.min(n - 1, (int) (e.getY() / getHeight() * n)));
                ((LinearLayoutManager) lista.getLayoutManager()).scrollToPositionWithOffset(adaptador.layout.primeiraFaixa[k], 0);
                atual(k + 1, n);
                bolha.setText((k + 1) + " / " + n);
                bolha.setTranslationX(dp(26));
                bolha.setTranslationY(Math.max(0, Math.min(getHeight() - dp(30), e.getY() - dp(15))));
                bolha.setVisibility(View.VISIBLE);
            } else {
                lista.post(() -> avisarPosicao());
            }
            invalidate();
            return true;
        }
    }

    /* ---------- lista ---------- */

    private static final class Item extends RecyclerView.ViewHolder {
        String chave;
        Future<?> tarefa;

        Item(View v) { super(v); }

        void soltar() {
            if (tarefa != null) tarefa.cancel(false);
            tarefa = null; chave = null;
            if (itemView instanceof ImageView) ((ImageView) itemView).setImageDrawable(null);
        }
    }

    private final class Paginas extends RecyclerView.Adapter<Item> {
        private final List<Pagina> paginas;
        private final List<int[]> tamanhos;
        LayoutLeitura layout;
        private int largura, larguraDasFalas;

        Paginas(List<Pagina> paginas, List<int[]> tamanhos) { this.paginas = paginas; this.tamanhos = tamanhos; }

        void medir(int novaLargura) {
            largura = novaLargura;
            if (larguraDasFalas == 0) larguraDasFalas = novaLargura;   // as falas foram desenhadas para esta largura
            layout = new LayoutLeitura(tamanhos, novaLargura);
        }

        @Override
        public int getItemCount() { return layout.faixas.size() + 1; }   // + cartão do fim

        @Override
        public int getItemViewType(int posicao) { return posicao < layout.faixas.size() ? 0 : 1; }

        @Override
        public Item onCreateViewHolder(ViewGroup pai, int tipo) {
            if (tipo == 1) {
                LinearLayout c = new LinearLayout(pai.getContext());
                c.setGravity(Gravity.CENTER);
                c.setPadding(dp(12), dp(32), dp(12), dp(96));
                c.setLayoutParams(new RecyclerView.LayoutParams(-1, -2));
                return new Item(c);
            }
            ImageView v = new ImageView(pai.getContext());
            v.setScaleType(ImageView.ScaleType.FIT_XY);
            v.setLayoutParams(new RecyclerView.LayoutParams(-1, 1));
            return new Item(v);
        }

        @Override
        public void onBindViewHolder(Item item, int posicao) {
            item.soltar();
            if (posicao >= layout.faixas.size()) {
                LinearLayout c = (LinearLayout) item.itemView;
                c.removeAllViews();
                if (idAnterior != null) c.addView(botao("Anterior", "Capítulo anterior", v -> navegar(idAnterior)));
                c.addView(botao("Capítulos", "Capítulos da obra", v -> escolherCapitulo()));
                if (idProximo != null) c.addView(botao("Próximo", "Próximo capítulo", v -> navegar(idProximo)));
                return;
            }
            final LayoutLeitura.Faixa f = layout.faixas.get(posicao);
            item.itemView.getLayoutParams().height = f.altura;
            item.itemView.requestLayout();
            final boolean semTraducao = original;
            final int larg = largura, larguraFalas = larguraDasFalas;
            final String chave = posicao + ":" + larg + ":" + semTraducao;
            item.chave = chave;
            Bitmap pronto = cache.get(chave);
            if (pronto != null) { ((ImageView) item.itemView).setImageBitmap(pronto); return; }
            final LayoutLeitura atual = layout;
            final LruCache<String, Bitmap> destino = cache;
            item.tarefa = decodificadores.submit(() -> {
                Bitmap bmp = compor(atual, f, larg, larguraFalas, semTraducao);
                principal.post(() -> {
                    if (bmp != null) destino.put(chave, bmp);
                    if (chave.equals(item.chave)) ((ImageView) item.itemView).setImageBitmap(bmp);
                });
            });
        }

        @Override
        public void onViewRecycled(Item item) { item.soltar(); }

        /** Fora da thread da tela: a faixa já no tamanho da tela, com a limpeza e as falas. null = não abriu. */
        private Bitmap compor(LayoutLeitura l, LayoutLeitura.Faixa f, int larg, int larguraFalas, boolean semTraducao) {
            try {
                int[] t = tamanhos.get(f.pagina);
                Pagina p = paginas.get(f.pagina);
                Bitmap saida = Bitmap.createBitmap(larg, Math.max(1, f.altura), Bitmap.Config.ARGB_8888);
                Canvas c = new Canvas(saida);
                Paint filtro = new Paint(Paint.FILTER_BITMAP_FLAG);
                Rect inteiro = new Rect(0, 0, larg, f.altura);
                Bitmap pagina = trecho(p.arquivo, t, f, larg);
                if (pagina == null) return null;
                c.drawBitmap(pagina, null, inteiro, filtro);
                if (semTraducao) return saida;
                if (p.limpeza != null) {
                    Bitmap limpo = trecho(p.limpeza, t, f, larg);
                    if (limpo != null) c.drawBitmap(limpo, null, inteiro, filtro);
                }
                // falas desta página e das vizinhas: o texto de um balão cortado atravessa a emenda
                float escala = (float) larg / larguraFalas;
                for (int i = Math.max(0, f.pagina - 1); i <= Math.min(paginas.size() - 1, f.pagina + 1); i++) {
                    for (Fala x : paginas.get(i).falas) {
                        float cima = l.topos[i] + x.y * escala - f.y, altura = x.altura * escala;
                        if (cima >= f.altura || cima + altura <= 0) continue;
                        Bitmap b = BitmapFactory.decodeFile(x.arquivo.getPath());
                        if (b == null) continue;
                        float esquerda = x.x * escala;
                        c.drawBitmap(b, null, new android.graphics.RectF(esquerda, cima, esquerda + x.largura * escala, cima + altura), filtro);
                    }
                }
                return saida;
            } catch (RuntimeException | OutOfMemoryError e) {
                return null;
            }
        }
    }

    /** O pedaço do arquivo que corresponde à faixa. "tamanho" é o da página: a limpeza pode ter outra resolução. */
    @SuppressWarnings("deprecation")
    private static Bitmap trecho(File arquivo, int[] tamanho, LayoutLeitura.Faixa f, int larguraTela) {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(arquivo.getPath(), o);
        int w = o.outWidth, h = o.outHeight;
        if (w <= 0 || h <= 0) return null;
        o.inJustDecodeBounds = false;
        o.inSampleSize = BlocosPagina.amostra(w, larguraTela);
        int topo = (int) ((long) f.topo * h / tamanho[1]), base = (int) ((long) f.base * h / tamanho[1]);
        if (topo == 0 && base >= h) return BitmapFactory.decodeFile(arquivo.getPath(), o);
        try {
            BitmapRegionDecoder d = BitmapRegionDecoder.newInstance(arquivo.getPath(), false);
            try {
                return d.decodeRegion(new Rect(0, topo, w, Math.max(topo + 1, base)), o);
            } finally {
                d.recycle();
            }
        } catch (IOException e) {
            return null;
        }
    }
}
