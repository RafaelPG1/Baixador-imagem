package com.baixador.salvar;

import java.util.List;
import java.util.Locale;

/** Prepara o texto lido pelo OCR para o tradutor (sem Android: testável com java puro). */
final class TextoTela {
    private TextoTela() {}

    /** Junta as linhas de um bloco. Devolve "" quando não há o que traduzir (número, pontuação, risco solto). */
    static String juntar(List<String> linhas, String origem) {
        boolean semEspaco = origem.equals("ja") || origem.equals("zh");
        StringBuilder s = new StringBuilder();
        for (String linha : linhas) {
            String l = linha.trim();
            if (l.isEmpty()) continue;
            int n = s.length();
            if (n > 1 && s.charAt(n - 1) == '-' && Character.isLetter(s.charAt(n - 2))) s.setLength(n - 1);   // palavra partida no fim da linha
            else if (n > 0 && !semEspaco) s.append(' ');
            s.append(l);
        }
        String texto = s.toString();
        long letras = texto.codePoints().filter(Character::isLetter).count();
        if (letras < (semEspaco || origem.equals("ko") ? 1 : 2)) return "";
        return origem.equals("en") ? semCaixaAlta(texto) : texto;
    }

    /** Balão em CAIXA ALTA traduz mal no modelo local: volta para caixa de frase. */
    static String semCaixaAlta(String texto) {
        if (!texto.equals(texto.toUpperCase(Locale.ROOT))) return texto;
        char[] c = texto.toLowerCase(Locale.ROOT).toCharArray();
        boolean inicio = true;
        for (int i = 0; i < c.length; i++) {
            if (Character.isLetter(c[i])) {
                boolean pronome = c[i] == 'i' && (i == 0 || !Character.isLetter(c[i - 1])) && (i + 1 == c.length || !Character.isLetter(c[i + 1]));
                if (inicio || pronome) c[i] = Character.toUpperCase(c[i]);
                inicio = false;
            } else if (c[i] == '.' || c[i] == '!' || c[i] == '?') inicio = true;
        }
        return new String(c);
    }
}
