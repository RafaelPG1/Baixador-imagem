import com.baixador.salvar.Cofre;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Collections;
import java.util.Random;

/**
 * javac -d /tmp/t plugins/baixador-salvar/android/src/main/java/com/baixador/salvar/Cofre.java test/CofreTeste.java && java -cp /tmp/t CofreTeste
 * Inclui matar o processo (kill -9) no meio das gravações e conferir o que sobrou.
 */
public class CofreTeste {
    static int feitos;

    static void ok(boolean c, String m) { if (!c) throw new AssertionError(m); feitos++; }

    interface Acao { void run() throws IOException; }

    static void falha(Acao a, String m) {
        try { a.run(); } catch (IOException e) { feitos++; return; }
        throw new AssertionError("deveria falhar: " + m);
    }

    static byte[] bytes(long semente, int n) { byte[] b = new byte[n]; new Random(semente).nextBytes(b); return b; }

    static String capitulo(Cofre c, String id, int imagens, int tamanho) throws IOException {
        String p = c.nova(id);
        String[] nomes = new String[imagens], shas = new String[imagens];
        for (int i = 0; i < imagens; i++) {
            byte[] d = bytes(i, tamanho);
            shas[i] = Cofre.sha256(d);
            nomes[i] = shas[i] + ".jpg";
            c.gravar(p, nomes[i], shas[i], d);
        }
        c.confirmar(p, nomes, shas);
        return p;
    }

    public static void main(String[] args) throws Exception {
        if (args.length > 0) {   // processo filho: grava sem parar até ser morto
            Cofre c = new Cofre(new File(args[0]));
            while (true) System.out.println(capitulo(c, "cap", 30, 50_000));
        }
        File raiz = Files.createTempDirectory("cofre").toFile();
        Cofre c = new Cofre(new File(raiz, "biblioteca"));

        String p = capitulo(c, "Obra/Cap 1", 5, 1000);
        ok(c.conferir(p, true), "capítulo confirmado confere");
        File img = new File(new File(c.raiz(), p), Cofre.sha256(bytes(0, 1000)) + ".jpg");
        ok(Arrays.equals(Files.readAllBytes(img.toPath()), bytes(0, 1000)), "bytes iguais");
        ok(c.tamanho() > 5000 && c.livre() > 0, "tamanho e livre");

        byte[] original = Files.readAllBytes(img.toPath()), ruim = original.clone();
        ruim[500] ^= 1;
        Files.write(img.toPath(), ruim);
        ok(c.conferir(p, false) && !c.conferir(p, true), "um bit trocado só a conferência de conteúdo vê");
        Files.write(img.toPath(), Arrays.copyOf(original, 999));
        ok(!c.conferir(p, false), "arquivo truncado");
        img.delete();
        ok(!c.conferir(p, false), "arquivo ausente");

        String q = c.nova("x");
        byte[] d = bytes(9, 100);
        String sha = Cofre.sha256(d);
        falha(() -> c.gravar(q, sha + ".jpg", Cofre.sha256(bytes(8, 100)), d), "sha diferente");
        ok(new File(c.raiz(), q).list().length == 0, "nada fica depois da falha");
        falha(() -> c.gravar(q, "../fora.jpg", sha, d), "nome com ..");
        falha(() -> c.gravar("../" + q, sha + ".jpg", sha, d), "pasta com ..");
        falha(() -> c.apagar(".."), "apagar fora");
        falha(() -> c.apagar(""), "apagar raiz");
        falha(() -> c.confirmar(q, new String[] { sha + ".jpg" }, new String[] { sha }), "confirmar sem o arquivo");
        ok(!c.conferir(q, false), "sem manifesto não vale");
        falha(() -> c.gravar(p, sha + ".jpg", sha, d), "escrever em capítulo confirmado");
        falha(() -> c.confirmar(q, new String[0], new String[0]), "confirmar vazio");

        String bom = capitulo(c, "bom", 2, 100), orfa = capitulo(c, "orfa", 2, 100);
        ok(c.limparOrfas(Collections.singletonList(bom)) == 0 && c.conferir(orfa, true), "nunca apaga pasta criada nesta execução");
        c.limparIncompletas();
        ok(new File(c.raiz(), q).exists(), "incompleta desta execução fica");
        Cofre depois = new Cofre(c.raiz());   // app reaberto
        ok(depois.limparOrfas(Collections.<String>emptyList()) == 0 && depois.conferir(orfa, true), "lista vazia não apaga");
        depois.limparIncompletas();
        ok(!new File(c.raiz(), q).exists() && depois.conferir(bom, true), "incompleta some, confirmada fica");
        ok(depois.limparOrfas(Collections.singletonList(bom)) > 0 && !new File(c.raiz(), orfa).exists() && depois.conferir(bom, true), "órfã some");
        depois.apagar(bom);
        ok(!new File(c.raiz(), bom).exists(), "apagar");
        depois.apagarTudo();
        ok(depois.raiz().list().length == 0, "apagar tudo");

        // kill -9 no meio das gravações
        Random r = new Random(1);
        int confirmadas = 0, interrompidas = 0;
        for (int rodada = 0; rodada < 25; rodada++) {
            File dir = new File(raiz, "queda" + rodada);
            Process filho = new ProcessBuilder(System.getProperty("java.home") + "/bin/java", "-cp", System.getProperty("java.class.path"), "CofreTeste", dir.getPath())
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
            while (dir.list() == null || dir.list().length == 0) Thread.sleep(2);
            Thread.sleep(r.nextInt(250));
            filho.destroyForcibly().waitFor();
            Cofre reaberto = new Cofre(dir);
            int antes = dir.list().length;
            reaberto.limparIncompletas();
            interrompidas += antes - dir.list().length;
            for (String pasta : dir.list()) { ok(reaberto.conferir(pasta, true), "depois da queda, toda pasta com manifesto está íntegra"); confirmadas++; }
        }
        ok(interrompidas > 0 && confirmadas > 0, "as quedas pegaram capítulos pela metade e prontos");
        System.out.println("Cofre: ok (" + feitos + " conferências; quedas: " + confirmadas + " capítulos íntegros, " + interrompidas + " incompletos descartados)");
    }
}
