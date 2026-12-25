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
        System.out.println("TextoTelaTeste OK");
    }
}
