// javac -d /tmp/o plugins/baixador-salvar/android/src/main/java/com/baixador/salvar/Rede.java test/RedeCancelarTeste.java && java -cp /tmp/o com.baixador.salvar.RedeCancelarTeste
package com.baixador.salvar;

import com.sun.net.httpserver.HttpServer;
import java.io.File;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.util.HashMap;
import java.util.concurrent.atomic.AtomicBoolean;

public class RedeCancelarTeste {
  static int falhas = 0;
  static void check(boolean c, String n) { System.out.println((c ? "OK    " : "FALHOU ") + n); if (!c) falhas++; }

  public static void main(String[] x) throws Exception {
    HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    s.createContext("/lento", h -> {            // 64 pedaços de 64 KB, um a cada 100 ms (~6,4 s no total)
      h.sendResponseHeaders(200, 64L * 64 * 1024);
      try (OutputStream o = h.getResponseBody()) { byte[] b = new byte[64 * 1024]; for (int i = 0; i < 64; i++) { o.write(b); o.flush(); Thread.sleep(100); } } catch (Exception e) {}
    });
    s.createContext("/rapido", h -> { byte[] b = new byte[200000]; h.sendResponseHeaders(200, b.length); try (OutputStream o = h.getResponseBody()) { o.write(b); } });
    s.start();
    String base = "http://127.0.0.1:" + s.getAddress().getPort();
    try {
      File f = File.createTempFile("rede", ".zip");
      AtomicBoolean parar = new AtomicBoolean(false);
      new Thread(() -> { try { Thread.sleep(500); } catch (Exception e) {} parar.set(true); }).start();
      long t0 = System.currentTimeMillis(); String cod = "";
      try { Rede.baixar(base + "/lento", new HashMap<>(), f, 20000, null, parar::get); } catch (Rede.Falha e) { cod = e.codigo; }
      long ms = System.currentTimeMillis() - t0;
      check("CANCELADO".equals(cod), "cancelar lança CANCELADO (" + cod + ")");
      check(ms < 2500, "para em menos de 2,5 s, não espera o fim (" + ms + " ms)");
      check(!f.exists(), "arquivo parcial apagado");
      // sem cancelar: baixa tudo e grava
      File g = File.createTempFile("rede", ".zip");
      long n = Rede.baixar(base + "/rapido", new HashMap<>(), g, 20000, null, () -> false);
      check(n == 200000 && g.length() == 200000, "sem cancelar, o arquivo completo é preservado");
      // overload antigo continua valendo
      check(Rede.baixar(base + "/rapido", new HashMap<>(), g, 20000, null) == 200000, "assinatura antiga (5 argumentos) segue funcionando");
      g.delete();
    } finally { s.stop(0); }
    System.exit(falhas == 0 ? 0 : 1);
  }
}
