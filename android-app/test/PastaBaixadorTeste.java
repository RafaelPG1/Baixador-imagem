// javac -d /tmp/o plugins/baixador-salvar/android/src/main/java/com/baixador/salvar/PastaBaixador.java test/PastaBaixadorTeste.java && java -cp /tmp/o com.baixador.salvar.PastaBaixadorTeste
package com.baixador.salvar;

import java.io.File;

public class PastaBaixadorTeste {
  static int falhas = 0;
  static void check(boolean c, String n) { System.out.println((c ? "OK    " : "FALHOU ") + n); if (!c) falhas++; }

  public static void main(String[] x) throws Exception {
    check(PastaBaixador.relativoPublico("zip", "Solo Leveling").equals("Download/Baixador/ZIPs/Solo Leveling"), "zip em ZIPs/<obra>");
    check(PastaBaixador.relativoPublico("txt", "Obra").equals("Download/Baixador/TXT/Obra"), "txt em TXT/<obra>");
    check(PastaBaixador.relativoPublico("qualquer", "O").startsWith("Download/Baixador/ZIPs/"), "tipo desconhecido cai em ZIPs");
    check(PastaBaixador.obraSegura("../../etc").indexOf('/') < 0 && !PastaBaixador.obraSegura("../../etc").startsWith("."), "obra sem barra nem ponto inicial");
    check(PastaBaixador.obraSegura("..").equals("Sem obra"), "'..' vira 'Sem obra'");
    check(PastaBaixador.obraSegura("a:b*c?").equals("a_b_c_"), "caracteres proibidos trocados");
    check(PastaBaixador.obraSegura(null).equals("Sem obra") && PastaBaixador.obraSegura("   ").equals("Sem obra"), "vazio/nulo");
    check(PastaBaixador.obraSegura("x".repeat(300)).length() == 120, "limite de 120");
    check(PastaBaixador.mime("txt").equals("text/plain") && PastaBaixador.mime("zip").equals("application/zip"), "mime");
    File base = java.nio.file.Files.createTempDirectory("fd").toFile();
    File p = PastaBaixador.pastaPrivada(base, "txt", "Obra Privada");
    check(p.getPath().replace('\\', '/').endsWith("Baixador/TXT/Obra Privada"), "pasta privada fora de Download");
    check(!p.getPath().contains("Download"), "privada nunca tem 'Download' no caminho");
    p.mkdirs(); File f = new File(p, "a.txt"); f.createNewFile();
    check(PastaBaixador.dentroDaRaizPrivada(base, f), "arquivo privado reconhecido");
    check(!PastaBaixador.dentroDaRaizPrivada(base, new File(base, "Baixador/../shared_prefs/x.xml")), "../ fora da raiz recusado");
    check(!PastaBaixador.dentroDaRaizPrivada(base, new File("/etc/passwd")), "/etc/passwd recusado");
    check(!PastaBaixador.dentroDaRaizPrivada(base, new File(base, "Baixador")), "a própria raiz não é arquivo");
    check(PastaBaixador.leiaMe().contains("privadas"), "LEIA-ME avisa das privadas");
    System.out.println(falhas == 0 ? "TUDO OK" : falhas + " FALHA(S)");
    System.exit(falhas == 0 ? 0 : 1);
  }
}
