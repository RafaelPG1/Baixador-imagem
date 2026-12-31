package com.baixador.salvar;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Collection;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Arquivos dos capítulos baixados, na área privada do app (Java puro, testável fora do Android).
 *
 * Uma pasta por VERSÃO de capítulo; nunca se escreve por cima de uma pasta já confirmada. A pasta só vale depois de
 * {@link #confirmar}, que relê cada arquivo do disco, confere o SHA-256 e grava o manifesto por último. O nome de cada
 * imagem é o próprio SHA-256, então nenhum texto vindo de fora (nome de obra ou de arquivo) vira caminho.
 */
public final class Cofre {
    static final String MANIFESTO = "manifesto";
    public static final String DADOS = "capitulo.json";
    private static final Pattern PASTA = Pattern.compile("[0-9a-f]{24}-[0-9]{1,19}-[0-9]{1,9}");
    private static final Pattern NOME = Pattern.compile("[0-9a-f]{64}(\\.[a-z0-9]{1,5})?|capitulo\\.json");

    private final File raiz;
    private final Set<String> criadas = new HashSet<>();   // desta execução do app: a limpeza de órfãs nunca as toca
    private int contador;

    public Cofre(File raiz) { this.raiz = raiz; }

    public File raiz() { return raiz; }

    public static String sha256(byte[] dados) { return hex(digest().digest(dados)); }

    private static MessageDigest digest() {
        try { return MessageDigest.getInstance("SHA-256"); } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder(b.length * 2);
        for (byte x : b) s.append(Character.forDigit((x >> 4) & 15, 16)).append(Character.forDigit(x & 15, 16));
        return s.toString();
    }

    private static String shaDoArquivo(File f) throws IOException {
        MessageDigest d = digest();
        byte[] buf = new byte[65536];
        try (InputStream in = new FileInputStream(f)) {
            for (int n; (n = in.read(buf)) > 0; ) d.update(buf, 0, n);
        }
        return hex(d.digest());
    }

    private File pasta(String nome) throws IOException {
        if (nome == null || !PASTA.matcher(nome).matches()) throw new IOException("pasta inválida");
        return new File(raiz, nome);
    }

    private static File arquivo(File pasta, String nome) throws IOException {
        if (nome == null || !NOME.matcher(nome).matches()) throw new IOException("nome de arquivo inválido");
        return new File(pasta, nome);
    }

    /** Pasta vazia e nova para (uma versão de) um capítulo. */
    public synchronized String nova(String id) throws IOException {
        String base = sha256(id.getBytes(StandardCharsets.UTF_8)).substring(0, 24);
        String nome;
        do nome = base + "-" + System.currentTimeMillis() + "-" + (++contador);
        while (new File(raiz, nome).exists());
        if (!new File(raiz, nome).mkdirs()) throw new IOException("sem espaço ou sem acesso para criar a pasta do capítulo");
        sincronizar(raiz);
        criadas.add(nome);
        return nome;
    }

    /** Grava, força para o disco, relê e compara. Se não conferir, não fica nada. */
    public void gravar(String pasta, String nome, String sha, byte[] dados) throws IOException {
        File p = pasta(pasta), destino = arquivo(p, nome), tmp = new File(p, nome + ".tmp");
        if (new File(p, MANIFESTO).exists()) throw new IOException("capítulo já confirmado");
        try {
            escrever(tmp, dados);
            if (tmp.length() != dados.length || !shaDoArquivo(tmp).equals(sha)) throw new IOException("o arquivo gravado não confere");
            Files.move(tmp.toPath(), destino.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            tmp.delete();
            if (raiz.getUsableSpace() < dados.length + (1 << 20)) throw new IOException("sem espaço no celular", e);
            throw e;
        }
    }

    private static void escrever(File f, byte[] dados) throws IOException {
        try (FileOutputStream out = new FileOutputStream(f)) {
            out.write(dados);
            out.getFD().sync();
        }
    }

    private static void sincronizar(File diretorio) {
        try (FileChannel c = FileChannel.open(diretorio.toPath(), StandardOpenOption.READ)) {
            c.force(true);
        } catch (IOException ignorado) {
            // nem todo sistema de arquivos deixa abrir um diretório
        }
    }

    /** Confere TODOS os arquivos pelo conteúdo e só então grava o manifesto (último passo). */
    public void confirmar(String pasta, String[] nomes, String[] shas) throws IOException {
        File p = pasta(pasta);
        if (nomes.length != shas.length || nomes.length == 0) throw new IOException("lista de arquivos inválida");
        StringBuilder m = new StringBuilder();
        for (int i = 0; i < nomes.length; i++) {
            File f = arquivo(p, nomes[i]);
            if (!f.isFile() || !shaDoArquivo(f).equals(shas[i])) throw new IOException("arquivo ausente ou diferente do original");
            m.append(nomes[i]).append('\t').append(f.length()).append('\t').append(shas[i]).append('\n');
        }
        m.append("fim\t").append(nomes.length).append('\n');
        File tmp = new File(p, MANIFESTO + ".tmp");
        escrever(tmp, m.toString().getBytes(StandardCharsets.UTF_8));
        Files.move(tmp.toPath(), new File(p, MANIFESTO).toPath(), StandardCopyOption.ATOMIC_MOVE);
        sincronizar(p);
    }

    /** A pasta tem manifesto completo e todos os arquivos batem (só o tamanho, ou também o conteúdo)? */
    public boolean conferir(String pasta, boolean conteudo) {
        try {
            File p = pasta(pasta), m = new File(p, MANIFESTO);
            if (!m.isFile()) return false;
            String[] linhas = new String(Files.readAllBytes(m.toPath()), StandardCharsets.UTF_8).split("\n");
            if (!linhas[linhas.length - 1].equals("fim\t" + (linhas.length - 1))) return false;
            for (int i = 0; i < linhas.length - 1; i++) {
                String[] c = linhas[i].split("\t");
                File f = arquivo(p, c[0]);
                if (!f.isFile() || f.length() != Long.parseLong(c[1])) return false;
                if (conteudo && !shaDoArquivo(f).equals(c[2])) return false;
            }
            return true;
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    /** Caminho de um arquivo do capítulo, para leitura direta (nomes validados: nada sai da biblioteca). */
    public File caminho(String pasta, String nome) throws IOException { return arquivo(pasta(pasta), nome); }

    public void apagar(String pasta) throws IOException { remover(pasta(pasta)); }

    public void apagarTudo() {
        File[] l = raiz.listFiles();
        if (l != null) for (File f : l) remover(f);
    }

    private static void remover(File f) {
        if (f.isDirectory()) {
            new File(f, MANIFESTO).delete();   // primeiro: uma exclusão interrompida vira "incompleta" e é limpa depois
            File[] l = f.listFiles();
            if (l != null) for (File x : l) remover(x);
        }
        f.delete();
    }

    /** Ao abrir o app: pastas sem manifesto são cópias interrompidas, nunca referenciadas. */
    public synchronized void limparIncompletas() {
        File[] l = raiz.listFiles();
        if (l != null) for (File f : l) if (!criadas.contains(f.getName()) && !new File(f, MANIFESTO).exists()) remover(f);
    }

    /** Pastas confirmadas que nenhum capítulo usa. Lista vazia não apaga nada (banco que não abriu parece vazio). */
    public synchronized int limparOrfas(Collection<String> usadas) {
        File[] l = raiz.listFiles();
        int n = 0;
        if (l == null || usadas.isEmpty()) return 0;
        for (File f : l) {
            if (usadas.contains(f.getName()) || criadas.contains(f.getName()) || !PASTA.matcher(f.getName()).matches()) continue;
            remover(f);
            n++;
        }
        return n;
    }

    public long tamanho() { return tamanho(raiz); }

    private static long tamanho(File f) {
        File[] l = f.listFiles();
        if (l == null) return f.isFile() ? f.length() : 0;
        long s = 0;
        for (File x : l) s += tamanho(x);
        return s;
    }

    public long livre() {
        File f = raiz;
        while (f != null && !f.exists()) f = f.getParentFile();
        return f == null ? 0 : f.getUsableSpace();
    }
}
