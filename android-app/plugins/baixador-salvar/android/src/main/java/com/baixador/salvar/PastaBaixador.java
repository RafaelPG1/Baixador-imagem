package com.baixador.salvar;

import java.io.File;

/** Regras puras (sem Android) do layout de arquivos: Download/Baixador/{ZIPs|TXT}/&lt;obra&gt;/ e o equivalente privado dentro do app. */
final class PastaBaixador {
    static final String RAIZ_PUBLICA = "Download/Baixador";

    private PastaBaixador() {}

    /** Tira caracteres que não podem ir em nome de arquivo/pasta (e "..") e limita o tamanho. */
    static String limpar(String texto) {
        if (texto == null) {
            return "";
        }
        String s = texto.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").replaceAll("^[ .]+|[ .]+$", "");
        return s.length() > 120 ? s.substring(0, 120) : s;
    }

    /** "txt" -> "TXT"; qualquer outra coisa -> "ZIPs". */
    static String subpasta(String tipo) {
        return "txt".equalsIgnoreCase(tipo) ? "TXT" : "ZIPs";
    }

    static String mime(String tipo) {
        return "txt".equalsIgnoreCase(tipo) ? "text/plain" : "application/zip";
    }

    static String obraSegura(String obra) {
        String o = limpar(obra);
        return o.isEmpty() ? "Sem obra" : o;
    }

    /** Valor de RELATIVE_PATH do MediaStore (termina sem barra; o MediaStore aceita com ou sem). */
    static String relativoPublico(String tipo, String obra) {
        return RAIZ_PUBLICA + "/" + subpasta(tipo) + "/" + obraSegura(obra);
    }

    /** Pasta privada do app (nunca vai para Downloads nem para o app Arquivos). base = getFilesDir(). */
    static File pastaPrivada(File base, String tipo, String obra) {
        return new File(new File(new File(base, "Baixador"), subpasta(tipo)), obraSegura(obra));
    }

    /** true se `alvo` está de fato dentro de base/Baixador (impede caminho forjado vindo do JS). */
    static boolean dentroDaRaizPrivada(File base, File alvo) {
        try {
            String raiz = new File(base, "Baixador").getCanonicalPath() + File.separator;
            return alvo.getCanonicalPath().startsWith(raiz);
        } catch (java.io.IOException erro) {
            return false;
        }
    }

    /** Texto do LEIA-ME.txt gravado em Download/Baixador. */
    static String leiaMe() {
        return "Baixador Leitor\r\n\r\n"
            + "ZIPs\\<obra>\\  capítulos traduzidos em ZIP\r\n"
            + "TXT\\<obra>\\   falas traduzidas em texto (um capítulo por arquivo)\r\n\r\n"
            + "Obras privadas NÃO ficam aqui: ficam dentro do app, protegidas pela senha.\r\n";
    }
}
