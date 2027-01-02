package com.baixador.salvar;

/** Contas do zoom do leitor nativo (Java puro). O mínimo é a largura da tela: a página nunca deixa borda dos lados. */
public final class Zoom {
    public static final float MINIMO = 1f, MAXIMO = 4f;

    private Zoom() {}

    /** Um dedo: a página anda mais que o dedo (1 = igual). O embalo ao soltar cresce junto. */
    public static final float GANHO = 1.6f;

    /** Onde a lista deve "ver" o dedo que começou em y0 e está em y. */
    public static float ampliarArrasto(float y0, float y) { return y0 + (y - y0) * GANHO; }

    /** Puxar para atualizar: desceu o bastante e bem mais que para o lado. */
    public static boolean puxou(float dx, float dy, float minimo) { return dy >= minimo && dy > 2 * Math.abs(dx); }

    /** Espera antes de reabrir uma página que falhou pela n-ésima vez; -1 = desiste e mostra "tentar de novo". */
    public static long esperaNovaTentativa(int falhas) { return falhas >= 1 && falhas <= 2 ? 500L * falhas * falhas : -1; }

    public static float limitar(float z) { return Float.isNaN(z) ? 1f : Math.max(MINIMO, Math.min(MAXIMO, z)); }

    /** Soltou quase no tamanho padrão: volta ao padrão. */
    public static float encaixar(float z) { return Math.abs(z - 1f) < 0.08f ? 1f : z; }

    /** Deslocamento horizontal da coluna: estreita fica no meio; larga não deixa sobrar faixa vazia. */
    public static float deslocamento(int tela, int coluna, float desejado) {
        if (coluna <= tela) return (tela - coluna) / 2f;
        return Math.max(tela - coluna, Math.min(0f, desejado));
    }
}
