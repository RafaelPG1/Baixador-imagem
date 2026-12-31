import com.baixador.salvar.CacheFalas;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;

/** javac -d /tmp/t plugins/baixador-salvar/android/src/main/java/com/baixador/salvar/CacheFalas.java test/CacheFalasTeste.java && java -cp /tmp/t CacheFalasTeste */
public class CacheFalasTeste {
    static void ok(boolean c, String m) { if (!c) throw new AssertionError(m); }

    static String chave(char c, int largura) { char[] x = new char[64]; Arrays.fill(x, c); return new String(x) + "-" + largura; }

    public static void main(String[] args) throws Exception {
        File raiz = Files.createTempDirectory("falas").toFile();
        CacheFalas c = new CacheFalas(raiz);
        String p1 = "0123456789abcdef01234567-1-1", p2 = "0123456789abcdef01234567-2-2";
        File d = c.abrir(p1, chave('a', 1080));
        ok(CacheFalas.ler(d, 0) == null, "nada preparado");
        CacheFalas.gravar(d, 0, Arrays.asList(new CacheFalas.Nova(new byte[100], -3, 5, 10, 20), new CacheFalas.Nova(new byte[50], 1, 2, 3, 4)));
        CacheFalas.gravar(d, 1, Collections.<CacheFalas.Nova>emptyList());
        List<CacheFalas.Fala> l = CacheFalas.ler(new CacheFalas(raiz).abrir(p1, chave('a', 1080)), 0);   // app reaberto
        ok(l.size() == 2 && l.get(0).x == -3 && l.get(0).altura == 20 && l.get(1).arquivo.length() == 50, "reaproveita");
        ok(CacheFalas.ler(d, 1).isEmpty(), "página sem balão visível também fica pronta");
        Files.write(l.get(0).arquivo.toPath(), new byte[99]);
        ok(CacheFalas.ler(d, 0) == null, "imagem truncada: desenha de novo");
        CacheFalas.gravar(d, 0, Collections.singletonList(new CacheFalas.Nova(new byte[9], 0, 0, 1, 1)));
        l.get(0).arquivo.delete();
        ok(CacheFalas.ler(d, 0) == null, "imagem ausente");
        Files.write(new File(d, "p2").toPath(), "9 0 0 1 1\n".getBytes());
        ok(CacheFalas.ler(d, 2) == null, "índice pela metade");

        File outra = c.abrir(p1, chave('b', 1080));
        ok(!d.exists() && CacheFalas.ler(outra, 0) == null, "dados novos: chave antiga some");
        for (String ruim : new String[] { "../x", "", chave('a', 1080) + "/.." }) {
            try { c.abrir(p1, ruim); throw new AssertionError("aceitou " + ruim); } catch (IOException e) { /* esperado */ }
            try { c.abrir(ruim, chave('a', 1)); throw new AssertionError("aceitou pasta " + ruim); } catch (IOException e) { /* esperado */ }
        }
        CacheFalas.gravar(outra, 0, Collections.singletonList(new CacheFalas.Nova(new byte[1000], 0, 0, 1, 1)));
        File segundo = c.abrir(p2, chave('a', 1080));
        CacheFalas.gravar(segundo, 0, Collections.singletonList(new CacheFalas.Nova(new byte[1000], 0, 0, 1, 1)));
        new File(raiz, p1).setLastModified(1000);
        c.aparar(new HashSet<>(Arrays.asList(p1, p2)), 1500, p2);
        ok(!new File(raiz, p1).exists() && segundo.exists(), "limite: sai o mais antigo, fica o aberto");
        c.aparar(Collections.<String>emptySet(), 1 << 20, null);
        ok(!new File(raiz, p2).exists() && c.tamanho() == 0, "capítulo excluído: cache some");
        System.out.println("CacheFalas: ok");
    }
}
