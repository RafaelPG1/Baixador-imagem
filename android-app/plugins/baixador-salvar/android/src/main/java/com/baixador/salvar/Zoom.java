package com.baixador.salvar;

/** Contas do zoom do leitor nativo (Java puro), com os mesmos limites do web/leitor/leitor.js. */
public final class Zoom {
    public static final float MINIMO = 0.25f, MAXIMO = 4f;

    private Zoom() {}

    public static float limitar(float z) { return Float.isNaN(z) ? 1f : Math.max(MINIMO, Math.min(MAXIMO, z)); }

    /** Soltou quase no tamanho padrão: volta ao padrão. */
    public static float encaixar(float z) { return Math.abs(z - 1f) < 0.08f ? 1f : z; }

    /** Deslocamento horizontal da coluna: estreita fica no meio; larga não deixa sobrar faixa vazia. */
    public static float deslocamento(int tela, int coluna, float desejado) {
        if (coluna <= tela) return (tela - coluna) / 2f;
        return Math.max(tela - coluna, Math.min(0f, desejado));
    }
}
