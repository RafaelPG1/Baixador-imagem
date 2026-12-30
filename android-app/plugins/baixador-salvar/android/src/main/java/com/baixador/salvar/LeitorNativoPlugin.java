package com.baixador.salvar;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapRegionDecoder;
import android.graphics.Color;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.LruCache;
import android.view.Choreographer;
import android.view.Gravity;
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

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * PROTÓTIPO (etapa 0): leitor nativo só de imagens, por cima da WebView, para comparar a rolagem com o leitor atual.
 * Recebe as páginas do app (o IndexedDB não é visível ao código nativo), grava em arquivos temporários no cache privado
 * e apaga tudo ao fechar. Sem tradução, limpeza, zoom, posição salva ou sincronização.
 */
@CapacitorPlugin(name = "LeitorNativo")
public class LeitorNativoPlugin extends Plugin {

    /** Uma faixa de uma página: o item da lista. */
    private static final class Bloco {
        final String arquivo;
        final int largura, alturaPagina, topo, base;

        Bloco(String arquivo, int largura, int alturaPagina, int topo, int base) {
            this.arquivo = arquivo; this.largura = largura; this.alturaPagina = alturaPagina; this.topo = topo; this.base = base;
        }
    }

    private final Handler principal = new Handler(Looper.getMainLooper());

    // Usados só na thread do plugin (abrir, pagina, mostrar, fechar).
    private final List<Bloco> recebidos = new ArrayList<>();
    private int paginas, falhas, contador;
    private volatile int sessao;           // 0 = fechado; também é lida e zerada na thread da tela

    // Usados só na thread da tela.
    private FrameLayout tela;
    private TextView titulo, aviso;
    private RecyclerView lista;
    private OnBackPressedCallback voltar;
    private ExecutorService decodificadores;
    private LruCache<String, Bitmap> cache;
    private String nome = "";

    // Medidor de quadros, só enquanto a lista rola.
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
        apagar(pasta());   // sobras de um app encerrado com o leitor aberto
    }

    private File pasta() { return new File(getContext().getCacheDir(), "proto-leitor"); }

    private static void apagar(File f) {
        File[] filhos = f.listFiles();
        if (filhos != null) for (File x : filhos) apagar(x);
        f.delete();
    }

    @PluginMethod
    public void abrir(PluginCall call) {
        final String rotulo = call.getString("titulo", "");
        final int minha = ++contador;
        apagar(pasta());
        recebidos.clear(); paginas = 0; falhas = 0;
        if (!new File(pasta(), String.valueOf(minha)).mkdirs()) { call.reject("sem espaço para os arquivos temporários"); return; }
        sessao = minha;
        getActivity().runOnUiThread(() -> {
            removerTela();
            nome = rotulo;
            montarTela();
            call.resolve(new JSObject().put("sessao", minha));
        });
    }

    /** Uma página, na ordem de leitura. Rejeita se o leitor foi fechado, o que encerra o envio no app. */
    @PluginMethod
    public void pagina(PluginCall call) {
        final int s = call.getInt("sessao", -1);
        final String dados = call.getString("base64");
        final int total = call.getInt("total", 0);
        if (s != sessao || dados == null) { call.reject("fechado"); return; }
        File f = new File(new File(pasta(), String.valueOf(s)), String.valueOf(paginas));
        try (FileOutputStream saida = new FileOutputStream(f)) {
            saida.write(Base64.decode(dados, Base64.DEFAULT));
        } catch (IOException | IllegalArgumentException e) {
            call.reject("não consegui gravar a página " + (paginas + 1));
            return;
        }
        paginas++;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(f.getPath(), o);
        if (o.outWidth <= 0 || o.outHeight <= 0) falhas++;
        else for (int[] x : BlocosPagina.faixas(o.outHeight)) recebidos.add(new Bloco(f.getPath(), o.outWidth, o.outHeight, x[0], x[1]));
        final int n = paginas;
        principal.post(() -> { if (s == sessao && aviso != null) aviso.setText("Preparando " + n + "/" + total + "…"); });
        call.resolve();
    }

    /** Só mostra depois de tudo copiado, para o envio não atrapalhar a rolagem que se quer medir. */
    @PluginMethod
    public void mostrar(PluginCall call) {
        final int s = call.getInt("sessao", -1);
        if (s != sessao) { call.reject("fechado"); return; }
        final List<Bloco> blocos = new ArrayList<>(recebidos);
        final int ruins = falhas;
        getActivity().runOnUiThread(() -> {
            if (s == sessao && lista != null) {
                lista.setAdapter(new Paginas(blocos));
                aviso.setText(ruins + " página(s) não abriram.");
                aviso.setVisibility(blocos.isEmpty() || ruins > 0 ? View.VISIBLE : View.GONE);
                aviso.setGravity(blocos.isEmpty() ? Gravity.CENTER : Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void fechar(PluginCall call) {
        getActivity().runOnUiThread(() -> { fecharTela(); call.resolve(); });
    }

    private int dp(int v) { return Math.round(v * getContext().getResources().getDisplayMetrics().density); }

    private TextView texto(float sp) {
        TextView t = new TextView(getContext());
        t.setTextColor(Color.WHITE);
        t.setTextSize(sp);
        return t;
    }

    private void montarTela() {
        tela = new FrameLayout(getContext());
        tela.setBackgroundColor(Color.rgb(10, 12, 20));
        tela.setClickable(true);   // toques não passam para a WebView de baixo
        LinearLayout coluna = new LinearLayout(getContext());
        coluna.setOrientation(LinearLayout.VERTICAL);

        LinearLayout barra = new LinearLayout(getContext());
        barra.setGravity(Gravity.CENTER_VERTICAL);
        Button fechar = new Button(getContext());
        fechar.setText("Fechar");
        fechar.setOnClickListener(v -> fecharTela());
        titulo = texto(13);
        titulo.setPadding(dp(10), 0, dp(10), 0);
        titulo.setLines(2);   // altura fixa: o medidor não muda o tamanho da lista
        titulo.setText("Nativo · " + nome);
        barra.addView(fechar);
        barra.addView(titulo, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));

        FrameLayout corpo = new FrameLayout(getContext());
        lista = new RecyclerView(getContext());
        LinearLayoutManager gerente = new LinearLayoutManager(getContext()) {
            @Override
            protected void calculateExtraLayoutSpace(RecyclerView.State estado, int[] extra) {
                extra[0] = extra[1] = getHeight();   // decodifica uma tela antes de a página aparecer
            }
        };
        lista.setLayoutManager(gerente);
        lista.setItemAnimator(null);
        lista.addOnScrollListener(new RecyclerView.OnScrollListener() {
            @Override
            public void onScrollStateChanged(RecyclerView rv, int estado) { medir(estado != RecyclerView.SCROLL_STATE_IDLE); }
        });
        lista.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            if (ol != or && r - l != or - ol && lista != null && lista.getAdapter() != null) lista.post(() -> { if (lista != null && lista.getAdapter() != null) lista.getAdapter().notifyDataSetChanged(); });
        });
        aviso = texto(16);
        aviso.setText("Preparando…");
        aviso.setGravity(Gravity.CENTER);
        corpo.addView(lista, new FrameLayout.LayoutParams(-1, -1));
        corpo.addView(aviso, new FrameLayout.LayoutParams(-1, -1));

        coluna.addView(barra, new LinearLayout.LayoutParams(-1, -2));
        coluna.addView(corpo, new LinearLayout.LayoutParams(-1, 0, 1));
        tela.addView(coluna, new FrameLayout.LayoutParams(-1, -1));

        ViewCompat.setOnApplyWindowInsetsListener(tela, (v, insets) -> {
            Insets i = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return insets;
        });
        ((ViewGroup) getActivity().findViewById(android.R.id.content)).addView(tela, new ViewGroup.LayoutParams(-1, -1));
        ViewCompat.requestApplyInsets(tela);

        // Registrado depois do plugin App, então o "voltar" do celular fecha só o protótipo.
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

    private void medir(boolean ligar) {
        if (ligar == medindo) return;
        medindo = ligar;
        if (ligar) { ultimoQuadro = 0; Choreographer.getInstance().postFrameCallback(medidor); return; }
        Choreographer.getInstance().removeFrameCallback(medidor);
        titulo.setText("Nativo · " + nome + "\nrolagem " + (tempoRolando / 1_000_000_000L) + " s · " + quadros + " quadros · >25 ms: " + lentos25 + " · >50 ms: " + lentos50);
    }

    private void removerTela() {
        if (tela == null) return;
        medindo = false;
        Choreographer.getInstance().removeFrameCallback(medidor);
        lista.setAdapter(null);
        decodificadores.shutdownNow();
        cache.evictAll();
        voltar.remove();
        ((ViewGroup) tela.getParent()).removeView(tela);
        tela = null; lista = null; titulo = null; aviso = null; voltar = null; decodificadores = null; cache = null;
    }

    private void fecharTela() {
        sessao = 0;
        removerTela();
        final File p = pasta();
        // Na thread do plugin, para não disputar com pagina() nem travar a tela.
        getBridge().execute(() -> { if (sessao == 0) apagar(p); });
    }

    @Override
    protected void handleOnDestroy() {
        sessao = 0;
        removerTela();
        apagar(pasta());
    }

    private static final class Item extends RecyclerView.ViewHolder {
        final ImageView imagem;
        String chave;
        Future<?> tarefa;

        Item(ImageView v) { super(v); imagem = v; }

        void soltar() {
            if (tarefa != null) tarefa.cancel(false);
            tarefa = null; chave = null;
            imagem.setImageDrawable(null);
        }
    }

    private final class Paginas extends RecyclerView.Adapter<Item> {
        private final List<Bloco> blocos;

        Paginas(List<Bloco> blocos) { this.blocos = blocos; }

        @Override
        public int getItemCount() { return blocos.size(); }

        @Override
        public Item onCreateViewHolder(ViewGroup pai, int tipo) {
            ImageView v = new ImageView(pai.getContext());
            v.setScaleType(ImageView.ScaleType.FIT_XY);   // a altura do item já tem a proporção da faixa
            v.setLayoutParams(new RecyclerView.LayoutParams(-1, 1));
            return new Item(v);
        }

        @Override
        public void onBindViewHolder(Item item, int posicao) {
            item.soltar();
            final Bloco b = blocos.get(posicao);
            final int largura = lista.getWidth() > 0 ? lista.getWidth() : getContext().getResources().getDisplayMetrics().widthPixels;
            item.imagem.getLayoutParams().height = BlocosPagina.alturaNaTela(b.topo, b.base, b.largura, largura);
            item.imagem.requestLayout();
            final String chave = b.arquivo + ':' + b.topo + ':' + largura;
            item.chave = chave;
            Bitmap pronto = cache.get(chave);
            if (pronto != null) { item.imagem.setImageBitmap(pronto); return; }
            final LruCache<String, Bitmap> destino = cache;
            item.tarefa = decodificadores.submit(() -> {
                Bitmap bmp = decodificar(b, largura);
                principal.post(() -> {
                    if (bmp != null) destino.put(chave, bmp);
                    if (chave.equals(item.chave)) item.imagem.setImageBitmap(bmp);
                });
            });
        }

        @Override
        public void onViewRecycled(Item item) { item.soltar(); }
    }

    /** Fora da thread da tela. null = não abriu (arquivo ruim, formato sem suporte, sem memória ou leitor fechado). */
    @SuppressWarnings("deprecation")   // newInstance(String, boolean): o substituto só existe a partir do Android 12
    private static Bitmap decodificar(Bloco b, int largura) {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inSampleSize = BlocosPagina.amostra(b.largura, largura);
        try {
            if (b.topo == 0 && b.base == b.alturaPagina) return BitmapFactory.decodeFile(b.arquivo, o);
            BitmapRegionDecoder d = BitmapRegionDecoder.newInstance(b.arquivo, false);
            try {
                return d.decodeRegion(new Rect(0, b.topo, b.largura, b.base), o);
            } finally {
                d.recycle();
            }
        } catch (IOException | RuntimeException | OutOfMemoryError e) {
            return null;
        }
    }
}
