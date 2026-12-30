package com.baixador.salvar;

import java.util.ArrayList;
import java.util.List;

/** Contas do protótipo de leitor nativo (Java puro, testável fora do Android). */
public final class BlocosPagina {
    /** Páginas muito altas viram faixas desta altura (pixels do arquivo): nenhum bitmap fica grande demais para desenhar. */
    public static final int ALTURA_MAXIMA = 2048;

    private BlocosPagina() {}

    /** Faixas {topo, base} que cobrem a página inteira, sem folga nem sobreposição. */
    public static List<int[]> faixas(int altura) {
        List<int[]> r = new ArrayList<>();
        for (int topo = 0; topo < altura; topo += ALTURA_MAXIMA) r.add(new int[] { topo, Math.min(altura, topo + ALTURA_MAXIMA) });
        return r;
    }

    /** Altura da faixa na tela. Arredonda as bordas (não a altura), para a soma das faixas dar a altura da página. */
    public static int alturaNaTela(int topo, int base, int larguraPagina, int larguraTela) {
        double escala = (double) larguraTela / larguraPagina;
        return (int) (Math.round(base * escala) - Math.round(topo * escala));
    }

    /** inSampleSize: maior potência de 2 que ainda entrega pelo menos a largura da tela. */
    public static int amostra(int larguraPagina, int larguraTela) {
        int s = 1;
        while (larguraTela > 0 && larguraPagina / (s * 2) >= larguraTela) s *= 2;
        return s;
    }
}
