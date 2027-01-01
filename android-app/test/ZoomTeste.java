import com.baixador.salvar.Zoom;

/** javac -d /tmp/t plugins/baixador-salvar/android/src/main/java/com/baixador/salvar/Zoom.java test/ZoomTeste.java && java -cp /tmp/t ZoomTeste */
public class ZoomTeste {
    static void ok(boolean c, String m) { if (!c) throw new AssertionError(m); }

    public static void main(String[] args) {
        ok(Zoom.limitar(9) == 4f && Zoom.limitar(0.25f) == 1f && Zoom.limitar(0.99f) == 1f && Zoom.limitar(Float.NaN) == 1f, "limites");
        ok(Zoom.encaixar(1.07f) == 1f && Zoom.encaixar(1.09f) == 1.09f, "encaixe");
        ok(Zoom.deslocamento(1000, 500, -300) == 250f, "estreita no meio");
        ok(Zoom.deslocamento(1000, 3000, 50) == 0f && Zoom.deslocamento(1000, 3000, -5000) == -2000f && Zoom.deslocamento(1000, 3000, -700) == -700f, "larga presa nas bordas");
        java.util.Random r = new java.util.Random(1);   // zoom e arrasto quaisquer: a coluna sempre cobre a tela
        for (int i = 0; i < 100000; i++) {
            int tela = 320 + r.nextInt(2000), col = Math.round(tela * Zoom.limitar(r.nextFloat() * 6));
            float d = Zoom.deslocamento(tela, col, (r.nextFloat() - 0.5f) * 20000);
            ok(d <= 0 && d + col >= tela, "borda à mostra: tela " + tela + " coluna " + col + " deslocamento " + d);
        }
        System.out.println("Zoom: ok");
    }
}
