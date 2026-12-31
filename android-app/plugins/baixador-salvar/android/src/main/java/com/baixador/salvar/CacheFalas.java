package com.baixador.salvar;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Textos traduzidos já desenhados (uma imagem por fala), guardados entre aberturas. Java puro.
 *
 * raiz/&lt;pasta do capítulo no Cofre&gt;/&lt;chave&gt;/p3-0.png … p3 (índice da página, gravado por último).
 * Imagens novas geram outra pasta no Cofre; dados, versão do app ou largura novos geram outra chave: nada antigo é reaproveitado.
 * Só o texto é guardado: as páginas e limpezas são lidas direto do Cofre, sem cópia.
 */
public final class CacheFalas {
    public static final class Fala {
        public final File arquivo;
        public final int x, y, largura, altura;   // pixels, a partir do alto da própria página

        public Fala(File arquivo, int x, int y, int largura, int altura) {
            this.arquivo = arquivo; this.x = x; this.y = y; this.largura = largura; this.altura = altura;
        }
    }

    /** Uma fala recém-desenhada. */
    public static final class Nova {
        final byte[] png;
        final int x, y, largura, altura;

        public Nova(byte[] png, int x, int y, int largura, int altura) {
            this.png = png; this.x = x; this.y = y; this.largura = largura; this.altura = altura;
        }
    }

    private static final Pattern PASTA = Pattern.compile("[0-9a-f]{24}-[0-9]{1,19}-[0-9]{1,9}");
    private static final Pattern CHAVE = Pattern.compile("[0-9a-f]{64}-[0-9]{1,5}");

    private final File raiz;

    public CacheFalas(File raiz) { this.raiz = raiz; }

    /** Pasta do cache deste capítulo nesta chave. Apaga as chaves antigas dele. */
    public File abrir(String pasta, String chave) throws IOException {
        if (pasta == null || chave == null || !PASTA.matcher(pasta).matches() || !CHAVE.matcher(chave).matches()) throw new IOException("chave de cache inválida");
        File capitulo = new File(raiz, pasta), d = new File(capitulo, chave);
        File[] antigas = capitulo.listFiles();
        if (antigas != null) for (File f : antigas) if (!f.getName().equals(chave)) remover(f);
        if (!d.isDirectory() && !d.mkdirs()) throw new IOException("sem espaço para o cache");
        capitulo.setLastModified(System.currentTimeMillis());   // usado agora: último a ser aparado
        return d;
    }

    private static void escrever(File destino, byte[] dados) throws IOException {
        File tmp = new File(destino.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(dados);
        }
        Files.move(tmp.toPath(), destino.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
    }

    public static void gravar(File d, int pagina, List<Nova> falas) throws IOException {
        StringBuilder indice = new StringBuilder();
        for (int i = 0; i < falas.size(); i++) {
            Nova n = falas.get(i);
            escrever(new File(d, "p" + pagina + "-" + i + ".png"), n.png);
            indice.append(n.png.length).append(' ').append(n.x).append(' ').append(n.y).append(' ').append(n.largura).append(' ').append(n.altura).append('\n');
        }
        indice.append("fim ").append(falas.size()).append('\n');
        escrever(new File(d, "p" + pagina), indice.toString().getBytes(StandardCharsets.UTF_8));
    }

    /** null = página não preparada (ou incompleta: será desenhada de novo). */
    public static List<Fala> ler(File d, int pagina) {
        try {
            File indice = new File(d, "p" + pagina);
            if (!indice.isFile()) return null;
            String[] l = new String(Files.readAllBytes(indice.toPath()), StandardCharsets.UTF_8).split("\n");
            if (!l[l.length - 1].equals("fim " + (l.length - 1))) return null;
            List<Fala> r = new ArrayList<>();
            for (int i = 0; i < l.length - 1; i++) {
                String[] c = l[i].split(" ");
                File png = new File(d, "p" + pagina + "-" + i + ".png");
                if (!png.isFile() || png.length() != Long.parseLong(c[0])) return null;
                r.add(new Fala(png, Integer.parseInt(c[1]), Integer.parseInt(c[2]), Integer.parseInt(c[3]), Integer.parseInt(c[4])));
            }
            return r;
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    /** Apaga o cache de capítulos que não existem mais e, passando do limite, o dos abertos há mais tempo. */
    public void aparar(Set<String> existentes, long limite, String manter) {
        File[] l = raiz.listFiles();
        if (l == null) return;
        Arrays.sort(l, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        long total = 0;
        for (File f : l) {
            if (!f.getName().equals(manter) && !existentes.contains(f.getName())) { remover(f); continue; }
            total += tamanho(f);
            if (total > limite && !f.getName().equals(manter)) remover(f);
        }
    }

    public long tamanho() { return tamanho(raiz); }

    private static long tamanho(File f) {
        File[] l = f.listFiles();
        if (l == null) return f.isFile() ? f.length() : 0;
        long s = 0;
        for (File x : l) s += tamanho(x);
        return s;
    }

    private static void remover(File f) {
        File[] l = f.listFiles();
        if (l != null) for (File x : l) remover(x);
        f.delete();
    }
}
