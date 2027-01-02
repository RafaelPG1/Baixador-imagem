package com.baixador.salvar;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.view.MotionEvent;
import android.view.View;
import android.widget.FrameLayout;

import androidx.core.graphics.PathParser;

import java.util.ArrayList;
import java.util.List;

/** As peças de tela do leitor nativo: a faixa de página, a área com zoom por pinça e os botões flutuantes. */
final class Vistas {
    private Vistas() {}

    /** Um texto (do projeto ou da tradução de tela), em frações da LARGURA da coluna, a partir do alto da faixa. */
    static final class Selo {
        final Bitmap imagem;
        final float x, y, largura, altura;

        Selo(Bitmap imagem, float x, float y, float largura, float altura) {
            this.imagem = imagem; this.x = x; this.y = y; this.largura = largura; this.altura = altura;
        }
    }

    /** O que uma faixa mostra. A página fica na resolução do arquivo: ampliar não recompõe nem borra o texto. */
    static final class Conteudo {
        Bitmap pagina, limpeza;
        final List<Selo> selos = new ArrayList<>();

        int bytes() {
            int n = pagina.getAllocationByteCount() + (limpeza == null ? 0 : limpeza.getAllocationByteCount());
            for (Selo s : selos) n += s.imagem.getAllocationByteCount();
            return n;
        }
    }

    static final class FaixaView extends View {
        private final Paint filtro = new Paint(Paint.FILTER_BITMAP_FLAG);
        private final RectF destino = new RectF();
        Conteudo conteudo;
        boolean soPagina;   // "foto" para a tradução de tela: sem os textos, que não são para reler
        private boolean falhou;   // não abriu nem nas novas tentativas: mostra o convite para tocar

        FaixaView(Context c) { super(c); }

        void mostrar(Conteudo novo) { conteudo = novo; falhou = false; setOnClickListener(null); setClickable(false); invalidate(); }

        void falhar(OnClickListener tentar) { falhou = true; setOnClickListener(tentar); invalidate(); }

        @Override
        protected void onDraw(Canvas c) {
            Conteudo k = conteudo;
            if (k == null) {
                if (!falhou) return;
                float d = getResources().getDisplayMetrics().density;
                Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
                p.setColor(Color.rgb(154, 168, 186));
                p.setTextAlign(Paint.Align.CENTER);
                p.setTextSize(15 * d);
                float meio = Math.min(getHeight() / 2f, 160 * d);
                c.drawText("A página não abriu.", getWidth() / 2f, meio, p);
                p.setColor(Color.rgb(90, 162, 255));
                c.drawText("Toque para tentar de novo", getWidth() / 2f, meio + 28 * d, p);
                return;
            }
            float w = getWidth();
            destino.set(0, 0, w, getHeight());
            c.drawBitmap(k.pagina, null, destino, filtro);
            if (k.limpeza != null) c.drawBitmap(k.limpeza, null, destino, filtro);
            if (soPagina) return;
            for (Selo s : k.selos) {
                destino.set(s.x * w, s.y * w, (s.x + s.largura) * w, (s.y + s.altura) * w);
                c.drawBitmap(s.imagem, null, destino, filtro);
            }
        }
    }

    interface Gestos {
        float zoom();
        void zoom(float z, float x, float y);   // o ponto (x, y) da área fica parado
        void arrastar(float dx, float dy);      // dy só depois de uma pinça (antes dela a lista rola sozinha)
        void soltouPinca();
        boolean noTopo();                        // dá para puxar para atualizar
        void puxando(boolean visivel, boolean solte);
        void puxou();
    }

    /** Recebe os dois dedos antes da lista; com um dedo, acompanha o arrasto de lado sem tirar a rolagem dela. */
    static final class Palco extends FrameLayout {
        private final Gestos gestos;
        private boolean pinca;
        private float distancia, zoomInicial, x, y, x0, y0;
        private boolean puxavel;

        Palco(Context c, Gestos gestos) { super(c); this.gestos = gestos; }

        private static float distancia(MotionEvent e) { return (float) Math.hypot(e.getX(0) - e.getX(1), e.getY(0) - e.getY(1)); }

        /* Aqui, e não em onInterceptTouchEvent: a lista que já está rolando proíbe a interceptação, e a pinça não pegaria. */
        @Override
        public boolean dispatchTouchEvent(MotionEvent e) {
            int acao = e.getActionMasked();
            if (acao == MotionEvent.ACTION_DOWN) { pinca = false; x0 = e.getX(); y0 = e.getY(); puxavel = gestos.noTopo(); }
            if (!pinca) {
                if (acao == MotionEvent.ACTION_POINTER_DOWN && e.getPointerCount() == 2) {
                    gestos.puxando(false, false); puxavel = false;
                    pinca = true; distancia = Math.max(1, distancia(e)); zoomInicial = gestos.zoom();
                    if (getParent() != null) getParent().requestDisallowInterceptTouchEvent(true);
                    MotionEvent cancela = MotionEvent.obtain(e);
                    cancela.setAction(MotionEvent.ACTION_CANCEL);
                    super.dispatchTouchEvent(cancela);   // a lista para de rolar e não conta toque
                    cancela.recycle();
                    return true;
                }
                if (acao == MotionEvent.ACTION_MOVE && e.getPointerCount() == 1) gestos.arrastar(e.getX() - x, 0);
                x = e.getX(); y = e.getY();
                if (puxavel) {
                    float min = 96 * getResources().getDisplayMetrics().density, dx = x - x0, dy = y - y0;
                    boolean fim = acao == MotionEvent.ACTION_UP || acao == MotionEvent.ACTION_CANCEL;
                    gestos.puxando(!fim && Zoom.puxou(dx, dy, min / 3), Zoom.puxou(dx, dy, min));
                    if (acao == MotionEvent.ACTION_UP && Zoom.puxou(dx, dy, min)) gestos.puxou();
                }
                MotionEvent rapido = MotionEvent.obtain(e);
                rapido.offsetLocation(0, Zoom.ampliarArrasto(y0, e.getY()) - e.getY());
                super.dispatchTouchEvent(rapido);
                rapido.recycle();
                return true;
            }
            if (acao == MotionEvent.ACTION_MOVE) {
                if (e.getPointerCount() >= 2) {
                    if (distancia > 0) gestos.zoom(Zoom.limitar(zoomInicial * distancia(e) / distancia), (e.getX(0) + e.getX(1)) / 2, (e.getY(0) + e.getY(1)) / 2);
                } else {   // sobrou um dedo: continua arrastando
                    gestos.arrastar(e.getX() - x, (e.getY() - y) * Zoom.GANHO);
                    x = e.getX(); y = e.getY();
                }
            } else if (acao == MotionEvent.ACTION_POINTER_UP && e.getPointerCount() == 2) {
                int fica = e.getActionIndex() == 0 ? 1 : 0;
                x = e.getX(fica); y = e.getY(fica);
                distancia = 0;
                gestos.soltouPinca();
            } else if (acao == MotionEvent.ACTION_UP || acao == MotionEvent.ACTION_CANCEL) {
                pinca = false;
                if (distancia > 0) gestos.soltouPinca();
            }
            return true;
        }
    }

    /* Os mesmos desenhos dos botões de web/leitor/leitor.html e de tela.js (viewBox 24x24; arcos com as bandeiras separadas). */
    static final String ANTERIOR = "M15 6l-6 6 6 6", PROXIMO = "M9 6l6 6-6 6",
            CASA = "M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10",
            LIVRO = "M2 5c3-1 6-1 10 1 4-2 7-2 10-1v14c-3-1-6-1-10 1-4-2-7-2-10-1zM12 6v14",
            LISTA = "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
            IDIOMA = "M3 5h11M8.5 3v2M5 5c1 4 4 7 8 8M12 5c-1 4-4 7-8 8M13 21l4-10 4 10M14.5 17.5h5",
            TELA = "M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 10h8M12 10v6";

    static GradientDrawable fundo(int cor, float raio, int borda) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(cor);
        g.setCornerRadius(raio);
        if (borda != 0) g.setStroke(borda, Color.argb(31, 255, 255, 255));
        return g;
    }

    /** Botão redondo só com o desenho; "marcado" é o aria-pressed do leitor. */
    static final class Icone extends View {
        private final Path desenho;
        private final Paint tinta = new Paint(Paint.ANTI_ALIAS_FLAG);
        private boolean marcado;

        Icone(Context c, String caminho, String descricao, OnClickListener acao) {
            super(c);
            desenho = PathParser.createPathFromPathData(caminho);
            tinta.setStyle(Paint.Style.STROKE);
            tinta.setStrokeWidth(1.9f);
            tinta.setStrokeCap(Paint.Cap.ROUND);
            tinta.setStrokeJoin(Paint.Join.ROUND);
            tinta.setColor(Color.rgb(231, 235, 241));
            setContentDescription(descricao);
            setClickable(true);
            setFocusable(true);
            setOnClickListener(acao);
        }

        void marcar(boolean sim) {
            marcado = sim;
            setSelected(sim);
            setBackground(sim ? fundo(Color.argb(71, 90, 162, 255), 9 * getResources().getDisplayMetrics().density, 0) : null);
        }

        @Override
        public void setEnabled(boolean sim) {
            super.setEnabled(sim);
            setAlpha(sim ? 1f : 0.35f);
        }

        @Override
        protected void onDraw(Canvas c) {
            float lado = Math.min(getWidth(), getHeight()) * 0.5f;   // 22 de 44, como no CSS
            c.translate((getWidth() - lado) / 2, (getHeight() - lado) / 2);
            c.scale(lado / 24f, lado / 24f);
            c.drawPath(desenho, tinta);
        }
    }
}
