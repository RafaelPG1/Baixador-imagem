package com.baixador.salvar;

import java.util.Arrays;

public class TextoTelaTeste {
    static void igual(String esperado, String veio) {
        if (!esperado.equals(veio)) throw new AssertionError("esperado \"" + esperado + "\", veio \"" + veio + "\"");
    }

    public static void main(String[] args) {
        igual("I think i'm fine. Go!".replace("i'm", "I'm"), TextoTela.juntar(Arrays.asList("I THINK I'M", "FINE. GO!"), "en"));
        igual("Wonderful day", TextoTela.juntar(Arrays.asList("WONDER-", "FUL DAY"), "en"));
        igual("Hello there", TextoTela.juntar(Arrays.asList("Hello", "there"), "en"));
        igual("こんにちは", TextoTela.juntar(Arrays.asList("こん", "にちは"), "ja"));
        igual("", TextoTela.juntar(Arrays.asList("12", "!!"), "en"));
        // balão partido em dois blocos (1ª linha + resto) junta; balão distante e letra de outro tamanho não
        int[] g = TextoTela.agrupar(new int[][] {{100, 100, 300, 30, 30}, {90, 138, 320, 140, 31}, {150, 420, 250, 120, 30}, {150, 550, 250, 60, 60}});
        igual("0 0 2 3", g[0] + " " + g[1] + " " + g[2] + " " + g[3]);
        igual("true false false", TextoTela.caixaAlta(Arrays.asList("HEY,", "YOU")) + " " + TextoTela.caixaAlta(Arrays.asList("Hey")) + " " + TextoTela.caixaAlta(Arrays.asList("12")));
        System.out.println("TextoTelaTeste OK");
    }
}
