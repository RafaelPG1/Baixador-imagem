package com.baixador.salvar;

import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.text.InputType;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapRegionDecoder;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Typeface;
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
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * Leitor nativo dos capítulos baixados (RecyclerView por cima da WebView).
 *
 * O app (proto-nativo.js) decide tudo o que é guardado: posição, lido, idioma, capítulo vizinho. Aqui só se desenha e se
 * avisa o que aconteceu (evento "leitor"). Os textos traduzidos chegam como imagens transparentes, uma por fala,
 * desenhadas pelo mesmo código do leitor da WebView; ficam no {@link CacheFalas} e só são desenhadas uma vez. O capítulo
 * abre na hora e cada página traduzida aparece quando o texto dela está pronto. Cada faixa da lista guarda a página, a
 * limpeza e os textos separados e só os desenha juntos na tela: o zoom não recompõe nada.
 * Tradução de tela: daqui saem a "foto" da área visível e o lugar de cada página; o mesmo código do leitor da WebView
 * (tela.js) manda para o TradutorTela e devolve uma imagem por bloco, que fica só na memória.
 */
@CapacitorPlugin(name = "LeitorNativo")
public class LeitorNativoPlugin extends Plugin {

    private static final class Pagina {
        File arquivo, limpeza;
        List<CacheFalas.Fala> falas;   // null = texto ainda não desenhado (só a thread da tela troca)
        boolean semTexto;              // o desenho falhou: mostra o original, sem limpeza
        boolean ilegivel;              // nem o tamanho saiu do arquivo: tenta de novo antes de desistir
        List<Traduzido> tela = new ArrayList<>();   // tradução de tela (só memória; só a thread da tela troca)
    }

    private static final class Traduzido {
        final Bitmap imagem;
        final int x, y, largura, altura;   // mesmas unidades das falas

        Traduzido(Bitmap imagem, int x, int y, int largura, int altura) {
            this.imagem = imagem; this.x = x; this.y = y; this.largura = largura; this.altura = altura;
        }
    }

    private static final long LIMITE_CACHE = 150L * 1024 * 1024;

    private final Handler principal = new Handler(Looper.getMainLooper());

    // thread do plugin
    private int contador;
    private volatile int sessao;           // 0 = fechado
    private Cofre cofre;
    private CacheFalas falasGuardadas;
    private File pastaDoCache;

    // thread da tela
    private FrameLayout tela;
    private LinearLayout pilula, coluna, barraTela;
    private ScrollView painel;
    private TextView aviso, numeroCap, bolha, avisoTela, recado, puxar;
    private final android.util.SparseIntArray falhas = new android.util.SparseIntArray();   // faixa -> vezes que não abriu
    private final Runnable sumirRecado = () -> { if (recado != null) recado.setVisibility(View.GONE); };
    private final Runnable sumirAvisoTela = () -> { if (avisoTela != null) { avisoTela.setText(""); avisoTela.setVisibility(View.GONE); } };
    private Button escolhaIdioma;
    private Vistas.Icone anterior, proximo, idioma, botaoTela;
    private Vistas.Palco palco;
    private RecyclerView lista;
    private Barra progresso;
    private boolean mexeu;   // já rolou ou pulou: voltar ao alto também é posição a guardar
    private OnBackPressedCallback voltar;
    private ExecutorService decodificadores;
    private LruCache<String, Vistas.Conteudo> cache;
    private Paginas adaptador;
    private JSONArray capitulos = new JSONArray();
    private String idAnterior, idProximo;
    private boolean original, controles;
    private int larguraBase;               // largura da coluna sem zoom
    private float zoom = 1f, deslocado;    // deslocado = translationX da coluna
    private int versaoTela;                // muda a cada limpeza da tradução de tela: resposta atrasada é ignorada
    private String idiomaTela = "en";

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
        falasGuardadas = new CacheFalas(new File(getContext().getFilesDir(), "leitor-cache"));
        apagar(new File(getContext().getCacheDir(), "leitor-nativo"));   // temporários da versão anterior
        aparar(null);
    }

    private static void apagar(File f) {
        File[] filhos = f.listFiles();
        if (filhos != null) for (File x : filhos) apagar(x);
        f.delete();
    }

    private void aparar(String manter) {
        String[] pastas = cofre.raiz().list();
        falasGuardadas.aparar(new HashSet<>(Arrays.asList(pastas == null ? new String[0] : pastas)), LIMITE_CACHE, manter);
    }

    /**
     * Abre o capítulo já no ponto salvo. Devolve as páginas cujo texto ainda precisa ser desenhado ("faltam") e a largura
     * em que desenhar (a da tela em pé, para girar o aparelho não invalidar o cache).
     */
    @PluginMethod
    public void abrir(PluginCall call) {
        final int minha = ++contador;
        final JSONObject d = call.getData();
        final List<Pagina> paginas = new ArrayList<>();
        final List<int[]> tamanhos = new ArrayList<>();
        final List<Integer> faltam = new ArrayList<>();
        final android.util.DisplayMetrics m = getContext().getResources().getDisplayMetrics();
        final int base = 2 * Math.min(m.widthPixels, m.heightPixels);   // textos no dobro: continuam nítidos com zoom
        try {
            String pasta = d.getString("pasta");
            pastaDoCache = falasGuardadas.abrir(pasta, d.getString("chave") + "-" + base);
            aparar(pasta);
            JSONArray l = d.getJSONArray("paginas");
            for (int i = 0; i < l.length(); i++) {
                JSONObject o = l.getJSONObject(i);
                Pagina p = new Pagina();
                p.arquivo = cofre.caminho(pasta, o.getString("arquivo"));
                if (!o.isNull("limpeza")) p.limpeza = cofre.caminho(pasta, o.getString("limpeza"));
                if (!o.optBoolean("falas")) p.falas = new ArrayList<>();
                else {
                    p.falas = CacheFalas.ler(pastaDoCache, i);
                    if (p.falas == null) faltam.add(i);
                }
                BitmapFactory.Options b = new BitmapFactory.Options();
                b.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(p.arquivo.getPath(), b);
                p.ilegivel = b.outWidth <= 0 || b.outHeight <= 0;
                if (p.ilegivel) tamanhos.add(new int[] { 1000, 1000 });   // mantém a numeração das páginas
                else tamanhos.add(new int[] { b.outWidth, b.outHeight });
                paginas.add(p);
            }
        } catch (JSONException | IOException e) {
            call.reject("capítulo inválido: " + e.getMessage());
            return;
        }
        sessao = minha;
        getActivity().runOnUiThread(() -> {
            if (minha != sessao) { call.reject("fechado"); return; }
            removerTela();
            montarTela();
            capitulos = d.optJSONArray("capitulos");
            if (capitulos == null) capitulos = new JSONArray();
            idAnterior = d.isNull("anterior") ? null : d.optString("anterior", null);
            idProximo = d.isNull("proximo") ? null : d.optString("proximo", null);
            original = d.optBoolean("original");
            numeroCap.setText(d.optString("numero"));
            montarPainel();
            anterior.setEnabled(idAnterior != null);
            proximo.setEnabled(idProximo != null);
            idioma.setEnabled(d.optBoolean("traduzido"));
            rotularIdioma();
            adaptador = new Paginas(paginas, tamanhos, base);
            zoom = Zoom.limitar((float) d.optDouble("zoom", 1));
            idiomaTela = d.optString("idiomaTela", "en");
            rotularIdiomaTela();
            botaoTela.setVisibility(d.optBoolean("tela") ? View.VISIBLE : View.GONE);
            larguraBase = larguraDisponivel();
            aplicarLargura();
            lista.setAdapter(adaptador);
            aviso.setVisibility(paginas.isEmpty() ? View.VISIBLE : View.GONE);
            aviso.setText("Capítulo sem páginas.");
            final int p = d.optInt("p", 1), indice = d.optInt("indice", -1);
            final double f = d.optDouble("f", 0);
            lista.post(() -> {
                if (minha != sessao || lista == null) return;
                if (p > 1 || f > 0.02) irPara(adaptador.layout.rolagemPara(p, f, lista.getHeight()));
                else if (indice > 0 && indice < adaptador.layout.topos.length) irPara(adaptador.layout.topos[indice]);
            });
            JSObject r = new JSObject();
            r.put("sessao", minha);
            r.put("largura", base);
            r.put("faltam", new JSArray(faltam));
            call.resolve(r);
        });
    }

    /** O texto de uma página, recém-desenhado. "falhou": não deu para desenhar; a página aparece no original. */
    @PluginMethod
    public void pagina(PluginCall call) {
        final int s = call.getInt("sessao", -1), i = call.getInt("i", -1);
        if (s != sessao || i < 0) { call.reject("fechado"); return; }
        final boolean falhou = Boolean.TRUE.equals(call.getBoolean("falhou", false));
        List<CacheFalas.Fala> prontas = new ArrayList<>();
        if (!falhou) {
            try {
                JSONArray l = call.getData().getJSONArray("falas");
                List<CacheFalas.Nova> novas = new ArrayList<>();
                for (int k = 0; k < l.length(); k++) {
                    JSONObject o = l.getJSONObject(k);
                    novas.add(new CacheFalas.Nova(Base64.decode(o.getString("base64"), Base64.DEFAULT), o.getInt("x"), o.getInt("y"), o.getInt("w"), o.getInt("h")));
                }
                CacheFalas.gravar(pastaDoCache, i, novas);
                prontas = CacheFalas.ler(pastaDoCache, i);
            } catch (JSONException | IOException | IllegalArgumentException e) {
                prontas = null;
            }
        }
        final List<CacheFalas.Fala> resultado = prontas;
        getActivity().runOnUiThread(() -> {
            if (s != sessao || adaptador == null) { call.reject("fechado"); return; }
            adaptador.chegou(i, falhou ? null : resultado);
            call.resolve();
        });
    }

    @PluginMethod
    public void fechar(PluginCall call) {
        getActivity().runOnUiThread(() -> { fecharTela(); call.resolve(); });
    }

    /* ---------- tradução de tela ---------- */

    private static final String[][] IDIOMAS = { { "en", "Inglês" }, { "ja", "Japonês" }, { "ko", "Coreano" }, { "zh", "Chinês" } };

    /** A área visível só com as páginas (e a limpeza, fora do original), e onde cada página está nela. */
    @PluginMethod
    public void telaFoto(PluginCall call) {
        final int s = call.getInt("sessao", -1);
        getActivity().runOnUiThread(() -> {
            if (s != sessao || adaptador == null) { call.reject("fechado"); return; }
            JSObject r = new JSObject();
            r.put("versao", versaoTela);
            final int w = palco.getWidth(), h = palco.getHeight(), rol = rolagem();
            if (w <= 0 || h <= 0 || rol < 0) { call.resolve(r); return; }
            final float escala = Math.min(1f, 1440f / w);
            LayoutLeitura l = adaptador.layout;
            JSArray trechos = new JSArray();
            for (int i = 0; i < l.topos.length; i++) {
                int cima = l.topos[i] - rol, base = cima + l.alturas[i];
                if (base <= 0 || cima >= h) continue;
                JSObject t = new JSObject();
                t.put("i", i);
                t.put("topo", Math.max(0, cima));
                t.put("base", Math.min(h, base));
                t.put("cima", cima);
                t.put("esq", (double) deslocado);
                t.put("escala", adaptador.tamanhos.get(i)[0] / (double) adaptador.largura);   // pixels do arquivo por pixel da tela
                trechos.put(t);
            }
            for (int i = 0; i < lista.getChildCount(); i++) {
                View v = lista.getChildAt(i);
                if (v instanceof Vistas.FaixaView && ((Vistas.FaixaView) v).conteudo == null && v.getBottom() > 0 && v.getTop() < h) { call.resolve(r); return; }   // ainda carregando
            }
            for (int i = 0; i < lista.getChildCount(); i++) {
                View v = lista.getChildAt(i);
                if (v instanceof Vistas.FaixaView) ((Vistas.FaixaView) v).soPagina = true;
            }
            Bitmap foto = Bitmap.createBitmap(Math.round(w * escala), Math.round(h * escala), Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(foto);
            c.scale(escala, escala);
            c.translate(deslocado, 0);
            lista.draw(c);
            for (int i = 0; i < lista.getChildCount(); i++) {
                View v = lista.getChildAt(i);
                if (v instanceof Vistas.FaixaView) ((Vistas.FaixaView) v).soPagina = false;
            }
            r.put("escala", (double) escala);
            r.put("trechos", trechos);
            decodificadores.execute(() -> {
                ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
                foto.compress(Bitmap.CompressFormat.JPEG, 90, jpeg);
                foto.recycle();
                r.put("imagem", Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP));
                call.resolve(r);
            });
        });
    }

    /** A tradução de uma página: imagens nas mesmas unidades das falas. Nada vai para o disco. */
    @PluginMethod
    public void telaPagina(PluginCall call) {
        final int s = call.getInt("sessao", -1), i = call.getInt("i", -1), v = call.getInt("versao", -1);
        final List<Traduzido> prontos = new ArrayList<>();
        try {
            JSONArray l = call.getData().getJSONArray("falas");
            for (int k = 0; k < l.length(); k++) {
                JSONObject o = l.getJSONObject(k);
                byte[] png = Base64.decode(o.getString("base64"), Base64.DEFAULT);
                Bitmap b = BitmapFactory.decodeByteArray(png, 0, png.length);
                if (b != null) prontos.add(new Traduzido(b, o.getInt("x"), o.getInt("y"), o.getInt("w"), o.getInt("h")));
            }
        } catch (JSONException | IllegalArgumentException e) {
            call.reject("tradução inválida");
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (s != sessao || adaptador == null || v != versaoTela || i < 0 || i >= adaptador.paginas.size()) { call.reject("fechado"); return; }
            adaptador.paginas.get(i).tela = prontos;
            adaptador.redesenhar(i);
            call.resolve();
        });
    }

    @PluginMethod
    public void telaAviso(PluginCall call) {
        final int s = call.getInt("sessao", -1);
        final String texto = call.getString("texto", "");
        getActivity().runOnUiThread(() -> {
            if (s == sessao && avisoTela != null) {
                principal.removeCallbacks(sumirAvisoTela);
                avisoTela.setText(texto);
                avisoTela.setVisibility(texto.isEmpty() ? View.GONE : View.VISIBLE);
                principal.postDelayed(sumirAvisoTela, 6000);   // o andamento se renova; o resultado some sozinho
            }
            call.resolve();
        });
    }

    /** Recado curto sobre a página, que some sozinho. "ms": quanto fica (andamento de um download renova). */
    @PluginMethod
    public void mensagem(PluginCall call) {
        final int s = call.getInt("sessao", -1), ms = call.getInt("ms", 4000);
        final String texto = call.getString("texto", "");
        getActivity().runOnUiThread(() -> {
            if (s == sessao) recadoNaTela(texto, ms);
            call.resolve();
        });
    }

    private void recadoNaTela(String texto, int ms) {
        if (recado == null) return;
        principal.removeCallbacks(sumirRecado);
        recado.setText(texto);
        recado.setVisibility(texto.isEmpty() ? View.GONE : View.VISIBLE);
        principal.postDelayed(sumirRecado, ms);
    }

    /* ---------- recarregar só o que falhou (posição, zoom e tradução ficam como estão) ---------- */

    /** true = o arquivo voltou a ser lido e o tamanho mudou: a geometria é refeita no mesmo ponto. */
    private boolean releTamanho(int i) {
        Pagina p = adaptador.paginas.get(i);
        if (!p.ilegivel) return false;
        BitmapFactory.Options b = new BitmapFactory.Options();
        b.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(p.arquivo.getPath(), b);
        if (b.outWidth <= 0 || b.outHeight <= 0) return false;
        p.ilegivel = false;
        adaptador.tamanhos.set(i, new int[] { b.outWidth, b.outHeight });
        return true;
    }

    /** Páginas ilegíveis que voltaram: refaz a geometria no mesmo ponto. */
    private boolean relerIlegiveis() {
        if (adaptador == null) return false;
        int rol = rolagem();
        LayoutLeitura.Posicao onde = rol >= 0 ? adaptador.layout.posicao(rol, lista.getHeight()) : null;
        boolean mudou = false;
        for (int i = 0; i < adaptador.paginas.size(); i++) mudou |= releTamanho(i);
        if (mudou) {
            falhas.clear();
            aplicarLargura();
            adaptador.notifyDataSetChanged();
            if (onde != null && rol > 0) irPara(adaptador.layout.rolagemPara(onde.p, onde.f, lista.getHeight()));
        }
        return mudou;
    }

    private void atualizarPaginas() {
        if (adaptador == null) return;
        boolean mudou = relerIlegiveis();
        int refeitas = 0;
        for (int i = 0; i < falhas.size(); i++) { adaptador.notifyItemChanged(falhas.keyAt(i)); refeitas++; }
        falhas.clear();
        JSONArray semTexto = new JSONArray();
        for (int i = 0; i < adaptador.paginas.size(); i++) if (adaptador.paginas.get(i).semTexto) semTexto.put(i);
        if (semTexto.length() > 0) {
            JSObject o = evento("refazer");
            o.put("paginas", semTexto);
            notifyListeners("leitor", o);
        }
        recadoNaTela(mudou || refeitas > 0 || semTexto.length() > 0 ? "Recarregando o que falhou…" : "Todas as páginas estão carregadas.", 2500);
    }

    /** Apaga a tradução desenhada (antes de uma nova). Devolve a versão que as próximas páginas precisam citar. */
    @PluginMethod
    public void telaLimpar(PluginCall call) {
        final int s = call.getInt("sessao", -1);
        getActivity().runOnUiThread(() -> {
            if (s != sessao || adaptador == null) { call.reject("fechado"); return; }
            limparTraducao();
            JSObject r = new JSObject();
            r.put("versao", versaoTela);
            call.resolve(r);
        });
    }

    /** Diagnóstico da tradução de tela (mesmas informações do leitor da WebView), com os quadros da rolagem daqui. */
    @PluginMethod
    public void telaDiagnostico(PluginCall call) {
        final String texto = call.getString("texto", "");
        getActivity().runOnUiThread(() -> {
            final String tudo = texto + "\n\n--- rolagem (leitor nativo) ---\nrolando " + (tempoRolando / 1_000_000_000L) + " s; quadros " + quadros
                    + "; acima de 25 ms: " + lentos25 + "; acima de 50 ms: " + lentos50;
            TextView t = texto(11);
            t.setText(tudo);
            t.setTextIsSelectable(true);
            t.setPadding(dp(12), dp(8), dp(12), dp(8));
            ScrollView r = new ScrollView(getContext());
            r.addView(t);
            new AlertDialog.Builder(getActivity(), android.R.style.Theme_Material_Dialog_Alert)
                    .setTitle("Diagnóstico")
                    .setView(r)
                    .setPositiveButton("Copiar", (dialogo, k) -> ((ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE))
                            .setPrimaryClip(ClipData.newPlainText("diagnóstico", tudo)))
                    .setNegativeButton("Fechar", null)
                    .show();
            call.resolve();
        });
    }

    private void limparTraducao() {
        versaoTela++;
        if (adaptador == null) return;
        for (int i = 0; i < adaptador.paginas.size(); i++) {
            Pagina p = adaptador.paginas.get(i);
            if (p.tela.isEmpty()) continue;
            p.tela = new ArrayList<>();
            adaptador.redesenhar(i);
        }
    }

    private void pedirTraducao() {
        if (adaptador == null) return;
        barraTela.setVisibility(View.VISIBLE);
        botaoTela.marcar(true);
        notifyListeners("leitor", evento("tela"));
    }

    private void fecharTraducao() {
        limparTraducao();
        barraTela.setVisibility(View.GONE);
        botaoTela.marcar(false);
        notifyListeners("leitor", evento("telaFechar"));
    }

    private void rotularIdiomaTela() {
        for (String[] i : IDIOMAS) if (i[0].equals(idiomaTela)) escolhaIdioma.setText(i[1]);
    }

    private void escolherIdiomaTela() {
        String[] nomes = new String[IDIOMAS.length];
        int marcado = 0;
        for (int i = 0; i < nomes.length; i++) {
            nomes[i] = IDIOMAS[i][1];
            if (IDIOMAS[i][0].equals(idiomaTela)) marcado = i;
        }
        new AlertDialog.Builder(getActivity(), android.R.style.Theme_Material_Dialog_Alert)
                .setTitle("Idioma do texto a traduzir")
                .setSingleChoiceItems(nomes, marcado, (dialogo, i) -> {
                    dialogo.dismiss();
                    if (IDIOMAS[i][0].equals(idiomaTela)) return;
                    idiomaTela = IDIOMAS[i][0];
                    rotularIdiomaTela();
                    JSObject o = evento("telaIdioma");
                    o.put("origem", idiomaTela);
                    notifyListeners("leitor", o);
                })
                .show();
    }

    /* ---------- zoom ---------- */

    private int larguraDisponivel() {
        int w = palco.getWidth();
        if (w <= 0) w = getActivity().findViewById(android.R.id.content).getWidth();
        return w > 0 ? w : getContext().getResources().getDisplayMetrics().widthPixels;
    }

    private void aplicarLargura() {
        int w = Math.max(1, Math.round(larguraBase * zoom));
        adaptador.medir(w);
        deslocado = Zoom.deslocamento(larguraBase, w, deslocado);
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(w, -1);
        lista.setLayoutParams(p);
        lista.setTranslationX(deslocado);
    }

    /** O ponto sob os dedos fica no lugar, como no leitor atual. */
    private void ampliar(float z, float x, float y) {
        if (adaptador == null || z == zoom) return;
        int rol = Math.max(0, rolagem());
        float fx = (x - deslocado) / adaptador.largura, fy = adaptador.layout.total > 0 ? (rol + y) / adaptador.layout.total : 0;
        zoom = z;
        int w = Math.max(1, Math.round(larguraBase * z));
        deslocado = x - fx * w;
        aplicarLargura();
        adaptador.notifyItemRangeChanged(0, adaptador.getItemCount());   // mesmas faixas: só mudam de tamanho
        int nova = Math.max(0, Math.round(fy * adaptador.layout.total - y));
        int i = adaptador.layout.faixaEm(nova);
        if (!adaptador.layout.faixas.isEmpty())
            ((LinearLayoutManager) lista.getLayoutManager()).scrollToPositionWithOffset(i, adaptador.layout.faixas.get(i).y - nova);
    }

    private final class GestosDoZoom implements Vistas.Gestos {
        @Override
        public float zoom() { return zoom; }

        @Override
        public void zoom(float z, float x, float y) { ampliar(z, x, y); }

        @Override
        public void arrastar(float dx, float dy) {
            if (adaptador == null) return;
            if (dy != 0) lista.scrollBy(0, Math.round(-dy));
            if (adaptador.largura <= larguraBase) return;
            deslocado = Zoom.deslocamento(larguraBase, adaptador.largura, deslocado + dx);
            lista.setTranslationX(deslocado);
            centralizarCartao();
        }

        @Override
        public void soltouPinca() {
            if (adaptador == null) return;
            ampliar(Zoom.encaixar(zoom), palco.getWidth() / 2f, palco.getHeight() / 2f);
            JSObject o = evento("zoom");
            o.put("zoom", (double) zoom);
            notifyListeners("leitor", o);
            lista.post(() -> { if (adaptador != null) { atualizarBarra(); avisarPosicao(); centralizarCartao(); } });
        }

        @Override
        public boolean noTopo() { return adaptador != null && rolagem() == 0; }

        @Override
        public void puxando(boolean visivel, boolean solte) {
            if (puxar == null) return;
            puxar.setVisibility(visivel ? View.VISIBLE : View.GONE);
            puxar.setText(solte ? "Solte para atualizar" : "Puxe para atualizar");
        }

        @Override
        public void puxou() { atualizarPaginas(); }
    }

    /** O cartão do fim não amplia junto: os botões dele ficam no meio da tela. */
    private void centralizarCartao() {
        for (int i = 0; i < lista.getChildCount(); i++) {
            View v = lista.getChildAt(i);
            if (v instanceof LinearLayout) v.setTranslationX(-deslocado + larguraBase / 2f - adaptador.largura / 2f);
        }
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

    private Vistas.Icone icone(String desenho, String descricao, ViewGroup onde, View.OnClickListener acao) {
        Vistas.Icone b = new Vistas.Icone(getContext(), desenho, descricao, acao);
        onde.addView(b, new LinearLayout.LayoutParams(dp(44), dp(44)));
        return b;
    }

    private LinearLayout caixa(int orientacao, int folga) {
        LinearLayout l = new LinearLayout(getContext());
        l.setOrientation(orientacao);
        l.setGravity(Gravity.CENTER_VERTICAL);
        l.setPadding(dp(folga), dp(folga), dp(folga), dp(folga));
        l.setBackground(Vistas.fundo(Color.argb(240, 33, 37, 44), dp(12), Math.max(1, dp(1))));
        l.setClickable(true);   // o toque entre os botões não passa para a página
        l.setVisibility(View.GONE);
        return l;
    }

    private FrameLayout.LayoutParams no(int largura, int altura, int onde, int esquerda, int topo, int direita, int base) {
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(largura, altura, onde);
        p.setMargins(esquerda, topo, direita, base);
        return p;
    }

    private void mostrarControles(boolean sim) {
        controles = sim;
        pilula.setVisibility(sim ? View.VISIBLE : View.GONE);
        coluna.setVisibility(sim ? View.VISIBLE : View.GONE);
        if (!sim) painel.setVisibility(View.GONE);
    }

    /** Lista de capítulos ao lado dos botões, do mais novo para o mais antigo, como no leitor atual. */
    private void montarPainel() {
        LinearLayout itens = new LinearLayout(getContext());
        itens.setOrientation(LinearLayout.VERTICAL);
        LinearLayout cabecalho = new LinearLayout(getContext());
        cabecalho.setGravity(Gravity.CENTER_VERTICAL);
        cabecalho.setPadding(dp(12), 0, 0, 0);
        TextView t = texto(16);
        t.setText("Capítulos");
        cabecalho.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        cabecalho.addView(botao("✕", "Fechar lista", v -> painel.setVisibility(View.GONE)));
        itens.addView(cabecalho);
        View marcado = null;
        for (int i = capitulos.length() - 1; i >= 0; i--) {
            JSONObject c = capitulos.optJSONObject(i);
            TextView a = texto(14);
            a.setText(c.optString("item", c.optString("rotulo")));
            a.setPadding(dp(12), dp(8), dp(12), dp(8));
            a.setMinHeight(dp(44));
            a.setGravity(Gravity.CENTER_VERTICAL);
            if (c.optBoolean("atual")) {
                marcado = a;
                a.setTextColor(Color.rgb(6, 35, 42));
                a.setBackground(Vistas.fundo(Color.rgb(34, 211, 238), dp(9), 0));
                a.setOnClickListener(v -> painel.setVisibility(View.GONE));
            } else a.setOnClickListener(v -> { painel.setVisibility(View.GONE); navegar(c.optString("id")); });
            itens.addView(a);
        }
        painel.removeAllViews();
        painel.addView(itens);
        final View atual = marcado;
        painel.setTag(atual);
    }

    private void alternarPainel() {
        if (painel.getVisibility() == View.VISIBLE) { painel.setVisibility(View.GONE); return; }
        mostrarControles(true);
        int largura = Math.min(dp(300), palco.getWidth() - dp(96));
        FrameLayout.LayoutParams p = (FrameLayout.LayoutParams) painel.getLayoutParams();
        p.width = largura;
        p.height = Math.round(palco.getHeight() * 0.72f);
        painel.setLayoutParams(p);
        painel.setVisibility(View.VISIBLE);
        painel.post(() -> {
            View atual = (View) painel.getTag();
            if (atual != null) painel.scrollTo(0, Math.max(0, atual.getTop() - painel.getHeight() / 2));
        });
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
                if (estado == RecyclerView.SCROLL_STATE_DRAGGING) mexeu = true;
                if (estado == RecyclerView.SCROLL_STATE_IDLE) avisarPosicao();
            }

            @Override
            public void onScrolled(RecyclerView rv, int dx, int dy) { atualizarBarra(); }
        });
        // Dois toques com a página parada mostram os controles, como no leitor atual.
        final GestureDetector toques = new GestureDetector(getContext(), new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onDoubleTap(MotionEvent e) {
                mostrarControles(!controles);
                return true;
            }
        });
        lista.addOnItemTouchListener(new RecyclerView.SimpleOnItemTouchListener() {
            @Override
            public boolean onInterceptTouchEvent(RecyclerView rv, MotionEvent e) {
                if (e.getActionMasked() == MotionEvent.ACTION_DOWN) progresso.abrir(false);   // tocou fora da barra
                if (rv.getScrollState() == RecyclerView.SCROLL_STATE_IDLE) {
                    MotionEvent fixo = MotionEvent.obtain(e);
                    fixo.offsetLocation(deslocado, 0);   // coordenadas da tela: arrastar de lado não vira toque
                    toques.onTouchEvent(fixo);
                    fixo.recycle();
                }
                return false;
            }
        });
        palco = new Vistas.Palco(getContext(), new GestosDoZoom());
        palco.addView(lista, new FrameLayout.LayoutParams(-1, -1));
        palco.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {   // tela girada
            if (adaptador != null && r - l > 0 && r - l != larguraBase) palco.post(() -> {
                if (adaptador == null || lista == null) return;
                larguraBase = palco.getWidth();
                aplicarLargura();
                adaptador.notifyDataSetChanged();
            });
        });

        progresso = new Barra(getContext());
        bolha = texto(13);
        bolha.setBackgroundColor(Color.argb(240, 33, 37, 44));
        bolha.setPadding(dp(10), dp(4), dp(10), dp(4));
        bolha.setVisibility(View.GONE);
        bolha.setGravity(Gravity.CENTER);
        bolha.setMinWidth(dp(44));
        bolha.setMinHeight(dp(44));
        bolha.setContentDescription("Ir para uma página");
        bolha.setOnClickListener(v -> pedirPagina());   // o número da barra também serve para digitar a página

        pilula = caixa(LinearLayout.HORIZONTAL, 4);
        anterior = icone(Vistas.ANTERIOR, "Capítulo anterior", pilula, v -> navegar(idAnterior));
        numeroCap = texto(14);
        numeroCap.setGravity(Gravity.CENTER);
        numeroCap.setMinWidth(dp(76));
        numeroCap.setTypeface(numeroCap.getTypeface(), Typeface.BOLD);
        pilula.addView(numeroCap);
        proximo = icone(Vistas.PROXIMO, "Próximo capítulo", pilula, v -> navegar(idProximo));

        mexeu = false;

        coluna = caixa(LinearLayout.VERTICAL, 6);
        icone(Vistas.CASA, "Voltar para a biblioteca", coluna, v -> sair("casa"));
        icone(Vistas.LIVRO, "Página da obra", coluna, v -> sair("obra"));
        icone(Vistas.LISTA, "Capítulos da obra", coluna, v -> alternarPainel());
        idioma = icone(Vistas.IDIOMA, "Ver o idioma original", coluna, v -> alternarIdioma());
        botaoTela = icone(Vistas.TELA, "Traduzir esta tela", coluna, v -> pedirTraducao());

        painel = new ScrollView(getContext());
        painel.setBackground(Vistas.fundo(Color.argb(240, 33, 37, 44), dp(12), Math.max(1, dp(1))));
        painel.setPadding(dp(6), dp(6), dp(6), dp(6));
        painel.setClickable(true);
        painel.setVisibility(View.GONE);

        barraTela = caixa(LinearLayout.HORIZONTAL, 6);
        escolhaIdioma = botao("Inglês", "Idioma do texto a traduzir", v -> escolherIdiomaTela());
        barraTela.addView(escolhaIdioma);
        avisoTela = texto(13);
        avisoTela.setPadding(dp(8), 0, dp(8), 0);
        avisoTela.setMaxWidth(Math.round(getContext().getResources().getDisplayMetrics().widthPixels * 0.4f));
        barraTela.addView(avisoTela);
        barraTela.addView(botao("ⓘ", "Diagnóstico", v -> notifyListeners("leitor", evento("telaDiag"))));
        barraTela.addView(botao("✕", "Fechar a tradução", v -> fecharTraducao()));
        controles = false;

        aviso = texto(16);
        aviso.setText("Preparando…");
        aviso.setGravity(Gravity.CENTER);

        recado = texto(14);
        puxar = texto(14);
        for (TextView t : new TextView[] { recado, puxar }) {
            t.setBackground(Vistas.fundo(Color.argb(235, 33, 37, 44), dp(20), Math.max(1, dp(1))));
            t.setPadding(dp(16), dp(8), dp(16), dp(8));
            t.setGravity(Gravity.CENTER);
            t.setVisibility(View.GONE);
        }
        avisoTela.setVisibility(View.GONE);
        falhas.clear();

        corpo.addView(palco, new FrameLayout.LayoutParams(-1, -1));
        corpo.addView(aviso, new FrameLayout.LayoutParams(-1, -1));
        corpo.addView(progresso, new FrameLayout.LayoutParams(dp(28), -1, Gravity.START));
        corpo.addView(bolha, new FrameLayout.LayoutParams(-2, -2, Gravity.START | Gravity.TOP));
        corpo.addView(pilula, no(-2, -2, Gravity.TOP | Gravity.END, 0, dp(10), dp(10), 0));
        corpo.addView(coluna, no(-2, -2, Gravity.TOP | Gravity.END, 0, dp(72), dp(10), 0));
        corpo.addView(painel, no(dp(280), -2, Gravity.TOP | Gravity.END, 0, dp(72), dp(76), 0));
        corpo.addView(barraTela, no(-2, -2, Gravity.BOTTOM | Gravity.START, dp(12), 0, dp(12), dp(12)));
        corpo.addView(puxar, no(-2, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL, 0, dp(12), 0, 0));
        corpo.addView(recado, no(-2, -2, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL, dp(40), 0, dp(40), dp(76)));   // acima da barra da tradução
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
        cache = new LruCache<String, Vistas.Conteudo>((int) (Runtime.getRuntime().maxMemory() / 4)) {
            @Override
            protected int sizeOf(String k, Vistas.Conteudo c) { return c.bytes(); }
        };
        tempoRolando = 0; quadros = lentos25 = lentos50 = 0;
    }

    private void medirQuadros(boolean ligar) {
        if (ligar == medindo) return;
        medindo = ligar;
        if (ligar) { ultimoQuadro = 0; Choreographer.getInstance().postFrameCallback(medidor); return; }
        Choreographer.getInstance().removeFrameCallback(medidor);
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

    /* ---------- ir para uma página ---------- */

    private void irParaPagina(int i) {
        if (adaptador == null || i < 0 || i >= adaptador.layout.topos.length) return;
        mexeu = true;
        lista.stopScroll();   // o embalo da rolagem não leva a página embora
        irPara(adaptador.layout.topos[i]);
    }

    private void pedirPagina() {
        if (adaptador == null || adaptador.layout.topos.length == 0) return;
        final int n = adaptador.layout.topos.length, minha = sessao;
        final EditText campo = new EditText(getActivity());
        campo.setInputType(InputType.TYPE_CLASS_NUMBER);
        campo.setHint("1 a " + n);
        campo.setSingleLine(true);
        campo.setImeOptions(EditorInfo.IME_ACTION_GO);
        final AlertDialog dialogo = new AlertDialog.Builder(getActivity(), android.R.style.Theme_Material_Dialog_Alert)
                .setTitle("Ir para a página")
                .setView(campo)
                .setNegativeButton("Cancelar", null)
                .setPositiveButton("Ir", null)
                .create();
        final Runnable ir = () -> {
            int p;
            try { p = Integer.parseInt(campo.getText().toString().trim()); }
            catch (NumberFormatException e) { p = 0; }
            if (p < 1 || p > n) { campo.setError("Digite de 1 a " + n); return; }
            dialogo.dismiss();
            if (minha == sessao) irParaPagina(p - 1);
        };
        campo.setOnEditorActionListener((v, acao, tecla) -> { ir.run(); return true; });
        dialogo.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE);
        dialogo.show();
        dialogo.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> ir.run());   // número inválido não fecha
        campo.requestFocus();
    }

    private void avisarPosicao() {
        int y = rolagem();
        if (y < 0 || (y == 0 && !mexeu)) return;   // abrir sem rolar não grava nada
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
        int p = adaptador.layout.posicao(y, lista.getHeight()).p, n = adaptador.layout.topos.length;
        progresso.atual(p, n);
    }

    private void navegar(String id) {
        if (id == null) return;
        avisarPosicao();
        JSObject o = evento("navegar");
        o.put("id", id);
        notifyListeners("leitor", o);
    }

    /* ---------- fim do capítulo: o mesmo cartão do leitor web ---------- */

    private String nomeCurto(String id, String prefixo) {
        for (int i = 0; i < capitulos.length(); i++) {
            JSONObject c = capitulos.optJSONObject(i);
            if (c == null || !c.optString("id").equals(id)) continue;
            String n = c.optString("numero", "");
            return n.isEmpty() ? c.optString("rotulo") : prefixo + n;
        }
        return prefixo.trim();
    }

    /** Botão do cartão. "antes"/"depois": ícone; "acao" null = apagado. */
    private LinearLayout botaoFim(String rotulo, String icone, boolean iconeDepois, boolean emCima, boolean principalDoCartao, View.OnClickListener acao) {
        LinearLayout b = new LinearLayout(getContext());
        b.setOrientation(emCima ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
        b.setGravity(Gravity.CENTER);
        b.setMinimumHeight(dp(principalDoCartao ? 56 : 58));
        b.setPadding(dp(6), dp(6), dp(6), dp(6));
        android.graphics.drawable.GradientDrawable f = Vistas.fundo(principalDoCartao ? Color.rgb(47, 111, 220) : Color.rgb(24, 32, 43), dp(8), 0);
        if (!principalDoCartao) f.setStroke(Math.max(1, dp(1)), Color.rgb(42, 53, 68));
        b.setBackground(f);
        TextView t = texto(principalDoCartao ? 16 : 12);
        t.setText(rotulo);
        t.setTypeface(t.getTypeface(), Typeface.BOLD);
        t.setSingleLine(true);
        t.setEllipsize(android.text.TextUtils.TruncateAt.END);
        t.setGravity(Gravity.CENTER);
        View i = null;
        if (icone != null) {
            i = new Vistas.Icone(getContext(), icone, "", null);
            i.setClickable(false);
            i.setFocusable(false);
            i.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        }
        if (i != null && !iconeDepois) b.addView(i, new LinearLayout.LayoutParams(dp(32), dp(emCima ? 22 : 32)));
        b.addView(t, new LinearLayout.LayoutParams(-2, -2));
        if (i != null && iconeDepois) b.addView(i, new LinearLayout.LayoutParams(dp(32), dp(32)));
        b.setContentDescription(rotulo);
        if (acao == null) { b.setAlpha(0.4f); b.setEnabled(false); }
        else { b.setFocusable(true); b.setOnClickListener(acao); }
        return b;
    }

    private void montarCartao(LinearLayout onde) {
        onde.removeAllViews();
        LinearLayout c = new LinearLayout(getContext());
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(14), dp(20), dp(14), dp(14));
        android.graphics.drawable.GradientDrawable f = Vistas.fundo(Color.rgb(13, 18, 25), dp(14), 0);
        f.setStroke(Math.max(1, dp(1)), Color.rgb(42, 53, 68));
        c.setBackground(f);

        TextView rotulo = texto(11);
        String numero = "";
        for (int i = 0; i < capitulos.length(); i++) {
            JSONObject x = capitulos.optJSONObject(i);
            if (x != null && x.optBoolean("atual")) numero = x.optString("numero", "");
        }
        rotulo.setText(numero.isEmpty() ? "FIM DO CAPÍTULO" : "FIM DO CAPÍTULO " + numero);
        rotulo.setTextColor(Color.rgb(154, 168, 186));
        rotulo.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        rotulo.setLetterSpacing(0.2f);
        rotulo.setGravity(Gravity.CENTER);
        c.addView(rotulo, new LinearLayout.LayoutParams(-1, -2));

        LinearLayout.LayoutParams grande = new LinearLayout.LayoutParams(-1, -2);
        grande.topMargin = dp(16);
        c.addView(botaoFim(idProximo == null ? "Último capítulo" : "Próximo: " + nomeCurto(idProximo, "Capítulo "),
                idProximo == null ? null : Vistas.PROXIMO, true, false, true, idProximo == null ? null : v -> navegar(idProximo)), grande);

        LinearLayout linha = new LinearLayout(getContext());
        LinearLayout[] tres = {
            botaoFim(idAnterior == null ? "Anterior" : nomeCurto(idAnterior, "Cap. "), Vistas.ANTERIOR, false, true, false, idAnterior == null ? null : v -> navegar(idAnterior)),
            botaoFim("Capítulos", Vistas.LISTA, false, true, false, v -> alternarPainel()),
            botaoFim("Ver a obra", Vistas.LIVRO, false, true, false, v -> sair("obra")),
        };
        for (int i = 0; i < tres.length; i++) {
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1);
            if (i > 0) p.leftMargin = dp(8);
            linha.addView(tres[i], p);
        }
        LinearLayout.LayoutParams l = new LinearLayout.LayoutParams(-1, -2);
        l.topMargin = dp(14);
        c.addView(linha, l);
        onde.addView(c, new LinearLayout.LayoutParams(Math.min(dp(610), larguraBase - dp(32)), -2));
    }

    private void rotularIdioma() {
        idioma.marcar(original);
        idioma.setContentDescription(original ? "Ver a tradução" : "Ver o idioma original");
    }

    /** Casa e livro: fecha o leitor e o app vai para a tela certa. */
    private void sair(String destino) {
        JSObject o = evento("sair");
        o.put("destino", destino);
        avisarPosicao();
        notifyListeners("leitor", o);
        fecharTela();
    }

    private void alternarIdioma() {
        original = !original;
        rotularIdioma();
        limparTraducao();   // como no leitor atual: trocar o idioma tira a tradução de tela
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
        principal.removeCallbacks(sumirRecado);
        principal.removeCallbacks(sumirAvisoTela);
        tela = null; lista = null; palco = null; recado = null; puxar = null; avisoTela = null; aviso = null; voltar = null; decodificadores = null; cache = null;
    }

    private void fecharTela() {
        if (tela == null) return;
        avisarPosicao();
        notifyListeners("leitor", evento("fechado"));
        sessao = 0;
        removerTela();
    }

    @Override
    protected void handleOnPause() {
        if (adaptador != null) avisarPosicao();   // saiu do app no meio da leitura
    }

    @Override
    protected void handleOnDestroy() {
        sessao = 0;
        removerTela();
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

        /* Tocar ou arrastar vale mesmo com a barra fina: antes ela só respondia depois de um toque rápido nos primeiros
           20dp, e qualquer arrasto ali era tratado como rolagem. */
        @Override
        public boolean onTouchEvent(MotionEvent e) {
            if (adaptador == null || n <= 0) return false;
            int acao = e.getActionMasked();
            if (acao == MotionEvent.ACTION_DOWN) {
                getParent().requestDisallowInterceptTouchEvent(true);
                lista.stopScroll();
                mexeu = true;
                abrir(true);
            }
            if (acao == MotionEvent.ACTION_DOWN || acao == MotionEvent.ACTION_MOVE) {
                int k = adaptador.layout.paginaDaBarra(e.getY(), getHeight());
                ((LinearLayoutManager) lista.getLayoutManager()).scrollToPositionWithOffset(adaptador.layout.primeiraFaixa[k], 0);
                atual(k + 1, n);
                bolha.setText(String.valueOf(k + 1));
                bolha.setTranslationX(dp(30));
                bolha.setTranslationY(Math.max(0, Math.min(getHeight() - dp(44), e.getY() - dp(22))));
                bolha.setVisibility(View.VISIBLE);
            } else if (acao == MotionEvent.ACTION_UP || acao == MotionEvent.ACTION_CANCEL) {
                lista.post(() -> { atualizarBarra(); avisarPosicao(); });   // só o ponto final vale (arrastar pelo fim não marca lido)
            }
            invalidate();
            return true;
        }
    }

    /* ---------- lista ---------- */

    private static final class Item extends RecyclerView.ViewHolder {
        String chave;
        Future<?> tarefa;
        int posicao = -1;
        Object dono;

        Item(View v) { super(v); }

        void cancelar() {
            if (tarefa != null) tarefa.cancel(false);
            tarefa = null; chave = null;
        }

        void soltar() {
            cancelar();
            posicao = -1;
            if (itemView instanceof Vistas.FaixaView) ((Vistas.FaixaView) itemView).mostrar(null);
        }
    }

    private final class Paginas extends RecyclerView.Adapter<Item> {
        private final List<Pagina> paginas;
        final List<int[]> tamanhos;
        LayoutLeitura layout;
        int largura;
        private final int larguraDasFalas;

        Paginas(List<Pagina> paginas, List<int[]> tamanhos, int larguraDasFalas) {
            this.paginas = paginas; this.tamanhos = tamanhos; this.larguraDasFalas = larguraDasFalas;
        }

        /** Texto de uma página chegou: redesenha as faixas dela e das vizinhas (balão que atravessa a emenda). */
        void chegou(int i, List<CacheFalas.Fala> falas) {
            if (i >= paginas.size()) return;
            Pagina p = paginas.get(i);
            p.semTexto = falas == null;
            p.falas = falas == null ? new ArrayList<CacheFalas.Fala>() : falas;
            redesenhar(i);
        }

        /** Faixas da página e das vizinhas (texto que atravessa a emenda). */
        void redesenhar(int i) {
            int de = layout.primeiraFaixa[Math.max(0, i - 1)], ultima = Math.min(paginas.size() - 1, i + 1);
            int ate = ultima + 1 < paginas.size() ? layout.primeiraFaixa[ultima + 1] : layout.faixas.size();
            notifyItemRangeChanged(de, ate - de);
        }

        void medir(int novaLargura) {
            largura = novaLargura;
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
                c.setPadding(0, dp(24), 0, dp(96));
                c.setLayoutParams(new RecyclerView.LayoutParams(-1, -2));
                return new Item(c);
            }
            Vistas.FaixaView v = new Vistas.FaixaView(pai.getContext());
            v.setLayoutParams(new RecyclerView.LayoutParams(-1, 1));
            return new Item(v);
        }

        @Override
        public void onBindViewHolder(Item item, int posicao) {
            final boolean mesma = item.posicao == posicao && item.dono == this;
            item.cancelar();
            if (posicao >= layout.faixas.size()) {
                item.posicao = posicao; item.dono = this;
                LinearLayout c = (LinearLayout) item.itemView;
                montarCartao(c);
                c.setTranslationX(-deslocado + larguraBase / 2f - largura / 2f);
                return;
            }
            item.posicao = posicao; item.dono = this;
            final LayoutLeitura.Faixa f = layout.faixas.get(posicao);
            final Vistas.FaixaView imagem = (Vistas.FaixaView) item.itemView;
            imagem.getLayoutParams().height = f.altura;
            imagem.requestLayout();
            if (!mesma) imagem.mostrar(null);   // redesenho da mesma faixa mantém a imagem até a nova ficar pronta
            final boolean semTraducao = original;
            final Pagina p = paginas.get(f.pagina);
            if (!semTraducao && p.falas == null) return;   // espera o texto: nunca mostra o balão limpo e vazio
            // falas desta página e das vizinhas, copiadas aqui na thread da tela
            final List<List<CacheFalas.Fala>> vizinhas = new ArrayList<>();
            final List<List<Traduzido>> daTela = new ArrayList<>();
            final int primeira = Math.max(0, f.pagina - 1);
            final StringBuilder estado = new StringBuilder();
            for (int i = primeira; i <= Math.min(paginas.size() - 1, f.pagina + 1); i++) {
                Pagina v = paginas.get(i);
                vizinhas.add(semTraducao ? null : v.falas);
                daTela.add(v.tela);
                estado.append(v.falas == null ? '0' : '1').append(v.tela.isEmpty() ? "" : "t" + versaoTela).append('.');
            }
            final boolean limpar = !semTraducao && !p.semTexto;
            final int[] t = tamanhos.get(f.pagina);
            final int alvo = Math.min(largura, t[0]);   // ampliado, a página vai na resolução do arquivo
            final String chave = posicao + ":" + BlocosPagina.amostra(t[0], alvo) + ":" + semTraducao + ":" + estado;
            item.chave = chave;
            Vistas.Conteudo pronto = cache.get(chave);
            if (pronto != null) { imagem.mostrar(pronto); return; }
            final LayoutLeitura atual = layout;
            final int larg = largura;
            final LruCache<String, Vistas.Conteudo> destino = cache;
            item.tarefa = decodificadores.submit(() -> {
                Vistas.Conteudo c = compor(atual, f, larg, alvo, limpar, vizinhas, daTela, primeira);
                principal.post(() -> {
                    if (c != null) { destino.put(chave, c); falhas.delete(posicao); }
                    if (!chave.equals(item.chave)) return;
                    if (c != null) { imagem.mostrar(c); return; }
                    final int vezes = falhas.get(posicao) + 1;
                    falhas.put(posicao, vezes);
                    final long espera = Zoom.esperaNovaTentativa(vezes);
                    if (espera >= 0) {   // de novo sozinho, com menos memória ocupada
                        destino.trimToSize(destino.maxSize() / 2);
                        principal.postDelayed(() -> { if (adaptador == Paginas.this && chave.equals(item.chave) && !relerIlegiveis()) notifyItemChanged(posicao); }, espera);
                    } else if (imagem.conteudo == null) imagem.falhar(x -> { falhas.delete(posicao); if (!relerIlegiveis()) notifyItemChanged(posicao); });
                });
            });
        }

        @Override
        public void onViewRecycled(Item item) { item.soltar(); }

        /** Fora da thread da tela: a página, a limpeza e os textos que caem nesta faixa. null = não abriu. */
        private Vistas.Conteudo compor(LayoutLeitura l, LayoutLeitura.Faixa f, int larg, int alvo, boolean limpar,
                                       List<List<CacheFalas.Fala>> vizinhas, List<List<Traduzido>> daTela, int primeira) {
            try {
                int[] t = tamanhos.get(f.pagina);
                Pagina p = paginas.get(f.pagina);
                Vistas.Conteudo k = new Vistas.Conteudo();
                k.pagina = trecho(p.arquivo, t, f, alvo);
                if (k.pagina == null) return null;
                if (limpar && p.limpeza != null) k.limpeza = trecho(p.limpeza, t, f, alvo);
                float alto = f.altura / (float) larg;
                // o texto de um balão cortado atravessa a emenda: entram os das vizinhas que caem aqui
                for (int i = 0; i < vizinhas.size(); i++) {
                    float cima = (l.topos[primeira + i] - f.y) / (float) larg, u = larguraDasFalas;
                    if (vizinhas.get(i) != null) for (CacheFalas.Fala x : vizinhas.get(i)) {
                        float y = cima + x.y / u, h = x.altura / u;
                        if (y >= alto || y + h <= 0) continue;
                        Bitmap b = BitmapFactory.decodeFile(x.arquivo.getPath());
                        if (b != null) k.selos.add(new Vistas.Selo(b, x.x / u, y, x.largura / u, h));
                    }
                }
                for (int i = 0; i < daTela.size(); i++) {   // a tradução de tela por cima de tudo
                    float cima = (l.topos[primeira + i] - f.y) / (float) larg, u = larguraDasFalas;
                    for (Traduzido x : daTela.get(i)) {
                        float y = cima + x.y / u, h = x.altura / u;
                        if (y < alto && y + h > 0) k.selos.add(new Vistas.Selo(x.imagem, x.x / u, y, x.largura / u, h));
                    }
                }
                return k;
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
        Rect r = new Rect(0, topo, w, Math.max(topo + 1, base));
        try {
            BitmapRegionDecoder d = BitmapRegionDecoder.newInstance(arquivo.getPath(), false);
            try {
                Bitmap b = d.decodeRegion(r, o);
                if (b != null) return b;
            } finally {
                d.recycle();
            }
        } catch (IOException e) { /* formato que o decodificador por região não abre: tenta inteira, abaixo */ }
        Bitmap inteira = BitmapFactory.decodeFile(arquivo.getPath(), o);
        if (inteira == null) return null;
        int cima = Math.min(inteira.getHeight() - 1, r.top / o.inSampleSize), fim = Math.min(inteira.getHeight(), r.bottom / o.inSampleSize);
        Bitmap parte = Bitmap.createBitmap(inteira, 0, cima, inteira.getWidth(), Math.max(1, fim - cima));
        if (parte != inteira) inteira.recycle();
        return parte;
    }
}
