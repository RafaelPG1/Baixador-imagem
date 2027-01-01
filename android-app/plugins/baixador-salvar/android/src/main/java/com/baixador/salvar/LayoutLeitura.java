package com.baixador.salvar;

import java.util.ArrayList;
import java.util.List;

/**
 * Geometria da coluna de páginas do leitor nativo, em pixels da tela (Java puro, testável fora do Android).
 * As contas de posição e de "lido" são as mesmas do web/leitor/leitor.js, para os dois leitores concordarem.
 */
public final class LayoutLeitura {
    /** Uma faixa de uma página: o item da lista. */
    public static final class Faixa {
        public final int pagina, topo, base;      // topo/base em pixels do arquivo
        public final int y, altura;               // posição e altura na coluna, em pixels da tela

        Faixa(int pagina, int topo, int base, int y, int altura) {
            this.pagina = pagina; this.topo = topo; this.base = base; this.y = y; this.altura = altura;
        }
    }

    public static final class Posicao {
        public final int p, indice;               // p: 1..n (histórico); indice: 0..n-1 (chave "pos:")
        public final double f;                    // fração dentro da página p
        public final boolean fim;                 // chegou ao fim rolando: marca como lido

        Posicao(int p, double f, int indice, boolean fim) { this.p = p; this.f = f; this.indice = indice; this.fim = fim; }
    }

    public final List<Faixa> faixas = new ArrayList<>();
    public final int[] topos, alturas, primeiraFaixa;
    public final int total;

    /** tamanhos[i] = {largura, altura} do arquivo da página i. */
    public LayoutLeitura(List<int[]> tamanhos, int larguraTela) {
        int n = tamanhos.size(), y = 0;
        topos = new int[n]; alturas = new int[n]; primeiraFaixa = new int[n];
        for (int i = 0; i < n; i++) {
            int[] t = tamanhos.get(i);
            topos[i] = y;
            primeiraFaixa[i] = faixas.size();
            for (int[] f : BlocosPagina.faixas(t[1])) {
                int h = BlocosPagina.alturaNaTela(f[0], f[1], t[0], larguraTela);
                faixas.add(new Faixa(i, f[0], f[1], y, h));
                y += h;
            }
            alturas[i] = y - topos[i];
        }
        total = y;
    }

    /** rolagem = pixels da coluna acima do alto da área visível. */
    public Posicao posicao(int rolagem, int alturaVisivel) {
        int n = topos.length;
        if (n == 0) return new Posicao(1, 0, 0, false);
        double meio = alturaVisivel * 0.4, alto = alturaVisivel * 0.3;
        int p = 1, indice = 0;
        for (int i = 0; i < n && topos[i] - rolagem <= meio; i++) p = i + 1;
        for (int i = 0; i < n && topos[i] - rolagem <= alto; i++) indice = i;
        double f = alturas[p - 1] > 0 ? Math.min(1, Math.max(0, (meio - (topos[p - 1] - rolagem)) / alturas[p - 1])) : 0;
        boolean noFim = total - rolagem <= alturaVisivel + 2;
        if (noFim) { p = n; f = 1; }
        return new Posicao(p, Math.round(f * 1000) / 1000.0, indice, noFim && rolagem > 0);
    }

    /** Rolagem que volta ao ponto salvo (p, f). */
    public int rolagemPara(int p, double f, int alturaVisivel) {
        if (p < 1 || p > topos.length) return 0;
        long y = Math.round(topos[p - 1] + f * alturas[p - 1] - alturaVisivel * 0.4);
        return (int) Math.max(0, Math.min(y, Math.max(0, total - 1)));
    }

    /** Página (0..n-1) da altura y de uma barra de progresso de altura h; fora da barra vale a ponta. */
    public int paginaDaBarra(float y, int h) {
        int n = topos.length;
        return h <= 0 ? 0 : Math.max(0, Math.min(n - 1, (int) (y / h * n)));
    }

    /** Página (0..n-1) que está no alto da área visível (1 px de folga do arredondamento). */
    public int paginaNoTopo(int rolagem) {
        int i = 0;
        while (i + 1 < topos.length && topos[i + 1] <= rolagem + 1) i++;
        return i;
    }

    /** Para onde vão os botões de subir (-1) e descer (+1). Subir no meio de uma página volta primeiro ao começo dela. */
    public int paginaVizinha(int rolagem, int sentido) {
        int i = paginaNoTopo(rolagem);
        if (sentido < 0 && rolagem > topos[i] + 1) return i;
        return Math.max(0, Math.min(topos.length - 1, i + sentido));
    }

    /** Faixa que contém a coordenada y da coluna. */
    public int faixaEm(int y) {
        int a = 0, b = faixas.size() - 1;
        while (a < b) {
            int m = (a + b + 1) / 2;
            if (faixas.get(m).y <= y) a = m; else b = m - 1;
        }
        return Math.max(0, a);
    }
}
