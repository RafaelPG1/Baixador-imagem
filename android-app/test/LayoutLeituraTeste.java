import com.baixador.salvar.LayoutLeitura;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;

/** javac -d /tmp/t plugins/baixador-salvar/android/src/main/java/com/baixador/salvar/{BlocosPagina,LayoutLeitura}.java test/LayoutLeituraTeste.java && java -cp /tmp/t LayoutLeituraTeste */
public class LayoutLeituraTeste {
    static void ok(boolean c, String m) { if (!c) throw new AssertionError(m); }

    public static void main(String[] args) {
        List<int[]> t = new ArrayList<>();
        for (int i = 0; i < 10; i++) t.add(new int[] { 800, 1500 });
        LayoutLeitura l = new LayoutLeitura(t, 1080);
        int h = 2000, pag = 2025;
        ok(l.total == 10 * pag && l.topos[3] == 3 * pag && l.faixas.size() == 10, "alturas");
        LayoutLeitura.Posicao a = l.posicao(0, h);
        ok(a.p == 1 && a.indice == 0 && !a.fim, "começo");
        a = l.posicao(3 * pag, h);
        ok(a.p == 4 && a.indice == 3 && Math.abs(a.f - 800.0 / pag) < 0.001 && !a.fim, "alto da página 4");
        ok(!l.posicao(l.total - h - 3, h).fim, "3 px antes do fim ainda não é lido");
        a = l.posicao(l.total - h, h);
        ok(a.fim && a.p == 10 && a.f == 1, "fim");

        LayoutLeitura curto = new LayoutLeitura(t.subList(0, 1), 1080);
        ok(!curto.posicao(0, 3000).fim, "capítulo menor que a tela: abrir não marca lido");

        // salvar e voltar cai no mesmo ponto, com páginas de tamanhos variados e altas (várias faixas)
        Random r = new Random(7);
        List<int[]> v = new ArrayList<>();
        for (int i = 0; i < 60; i++) v.add(new int[] { 700 + r.nextInt(400), 200 + r.nextInt(9000) });
        LayoutLeitura m = new LayoutLeitura(v, 1080);
        ok(m.faixas.size() > 60, "páginas altas viram faixas");
        int y = 0;
        for (LayoutLeitura.Faixa f : m.faixas) { ok(f.y == y, "faixas sem folga"); y += f.altura; }
        ok(y == m.total, "total");
        for (int k = 0; k < 5000; k++) {
            int rol = r.nextInt(m.total - h - 3);
            LayoutLeitura.Posicao s = m.posicao(rol, h);
            int volta = m.rolagemPara(s.p, s.f, h);
            if (rol >= h) ok(Math.abs(volta - rol) <= m.alturas[s.p - 1] * 0.001 + 2, "retomada: " + rol + " voltou " + volta);
            int i = m.faixaEm(rol);
            ok(m.faixas.get(i).y <= rol && rol < m.faixas.get(i).y + m.faixas.get(i).altura, "faixaEm");
        }
        ok(m.rolagemPara(0, 0, h) == 0 && m.rolagemPara(99, 0, h) == 0, "posição inválida");
        LayoutLeitura nav = new LayoutLeitura(java.util.Arrays.asList(new int[] { 100, 300 }, new int[] { 100, 20 }, new int[] { 100, 500 }), 1000);   // 3000, 200, 5000 px
        ok(nav.paginaDaBarra(-5, 900) == 0 && nav.paginaDaBarra(0, 900) == 0 && nav.paginaDaBarra(300, 900) == 1 && nav.paginaDaBarra(899, 900) == 2 && nav.paginaDaBarra(2000, 900) == 2 && nav.paginaDaBarra(10, 0) == 0, "toque na barra");
        ok(nav.paginaNoTopo(0) == 0 && nav.paginaNoTopo(2999) == 1 && nav.paginaNoTopo(3000) == 1 && nav.paginaNoTopo(3200) == 2, "página no alto");
        ok(nav.paginaVizinha(0, 1) == 1 && nav.paginaVizinha(3000, 1) == 2 && nav.paginaVizinha(4000, 1) == 2, "descer: uma por vez, inclusive a curta");
        ok(nav.paginaVizinha(4000, -1) == 2 && nav.paginaVizinha(3200, -1) == 1 && nav.paginaVizinha(3000, -1) == 0 && nav.paginaVizinha(0, -1) == 0, "subir: começo desta, depois a anterior");
        System.out.println("LayoutLeitura: ok");
    }
}
