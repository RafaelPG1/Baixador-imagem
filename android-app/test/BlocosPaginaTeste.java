import com.baixador.salvar.BlocosPagina;
import java.util.List;

/** javac -d /tmp/t plugins/baixador-salvar/android/src/main/java/com/baixador/salvar/BlocosPagina.java test/BlocosPaginaTeste.java && java -cp /tmp/t BlocosPaginaTeste */
public class BlocosPaginaTeste {
    static void ok(boolean c, String m) { if (!c) throw new AssertionError(m); }

    public static void main(String[] args) {
        for (int altura : new int[] { 1, 2047, 2048, 2049, 15000, 60000 }) {
            List<int[]> f = BlocosPagina.faixas(altura);
            int fim = 0, soma = 0;
            for (int[] x : f) {
                ok(x[0] == fim && x[1] > x[0] && x[1] - x[0] <= BlocosPagina.ALTURA_MAXIMA, "faixa em " + altura);
                fim = x[1];
                soma += BlocosPagina.alturaNaTela(x[0], x[1], 800, 1220);
            }
            ok(fim == altura, "cobre " + altura);
            ok(soma == Math.round(altura * 1220.0 / 800), "sem folga na tela " + altura);
        }
        ok(BlocosPagina.faixas(0).isEmpty(), "altura 0");
        ok(BlocosPagina.amostra(800, 1220) == 1, "menor que a tela");
        ok(BlocosPagina.amostra(2440, 1220) == 2, "o dobro");
        ok(BlocosPagina.amostra(2439, 1220) == 1, "quase o dobro");
        ok(BlocosPagina.amostra(5000, 1220) == 4, "quatro vezes");
        ok(BlocosPagina.amostra(800, 0) == 1, "tela sem largura ainda");
        System.out.println("BlocosPagina: ok");
    }
}
