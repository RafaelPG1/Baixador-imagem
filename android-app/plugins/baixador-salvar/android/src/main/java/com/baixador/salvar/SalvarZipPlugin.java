package com.baixador.salvar;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

/**
 * Baixa um ZIP do notebook (HTTPS, com o cabeçalho Authorization) direto para Download/Baixador/&lt;pasta&gt;/ no celular.
 * Usa o MediaStore: não pede permissão de armazenamento e o arquivo aparece no app Arquivos. O download vai em pedaços
 * (não carrega o ZIP inteiro na memória) e avisa o progresso pelo evento "progresso".
 */
@CapacitorPlugin(name = "SalvarZip")
public class SalvarZipPlugin extends Plugin {

    private static String limpar(String texto) {
        return PastaBaixador.limpar(texto);
    }

    @PluginMethod
    public void salvar(final PluginCall call) {
        final String endereco = call.getString("url");
        final String pasta = PastaBaixador.obraSegura(call.getString("pasta", ""));
        final String tipo = "txt".equalsIgnoreCase(call.getString("tipo", "zip")) ? "txt" : "zip";
        final boolean privada = Boolean.TRUE.equals(call.getBoolean("privada", false));   // obra privada: fica dentro do app, nunca em Downloads
        String pedido = limpar(call.getString("nome", "baixador.zip"));
        final String nome = pedido.isEmpty() ? "baixador." + tipo : pedido;
        final String id = call.getString("id", "");
        final JSObject cabecalhos = call.getObject("headers", new JSObject());
        if (endereco == null || !endereco.startsWith("https://")) {
            call.reject("Endereço inválido: só HTTPS.");
            return;
        }
        final String chave = id.isEmpty() ? nome : id;
        if (!ServicoDownload.CONTROLE.iniciar(chave)) {
            call.reject("Este capítulo já está sendo baixado.");          // sem download duplicado
            return;
        }
        ServicoDownload.iniciar(getContext(), "Baixando " + nome);          // serviço em primeiro plano: o download sobrevive ao app em 2º plano
        new Thread(
            new Runnable() {
                @Override
                public void run() {
                    ContentResolver resolver = getContext().getContentResolver();
                    Uri destino = null;
                    File arquivoPrivado = null;
                    File parcial = null;
                    HttpURLConnection conexao = null;
                    try {
                        conexao = (HttpURLConnection) new URL(endereco).openConnection();
                        conexao.setRequestMethod("GET");
                        conexao.setConnectTimeout(20000);
                        conexao.setReadTimeout(120000);
                        Iterator<String> chaves = cabecalhos.keys();
                        while (chaves.hasNext()) {
                            String chave = chaves.next();
                            conexao.setRequestProperty(chave, cabecalhos.getString(chave));
                        }
                        int status = conexao.getResponseCode();
                        if (status != 200) {
                            call.reject("O servidor respondeu " + status + ".");
                            return;
                        }
                        long total = conexao.getContentLengthLong();
                        String relativo;
                        if (privada) {
                            File dir = PastaBaixador.pastaPrivada(getContext().getFilesDir(), tipo, pasta);
                            if (!dir.isDirectory() && !dir.mkdirs()) {
                                call.reject("Não consegui criar a pasta privada do app.");
                                return;
                            }
                            arquivoPrivado = new File(dir, nome);
                            parcial = new File(dir, nome + ".part");
                            relativo = "(privado, dentro do app)/" + tipo.toUpperCase() + "/" + pasta;
                        } else {
                            relativo = PastaBaixador.relativoPublico(tipo, pasta);
                            ContentValues valores = new ContentValues();
                            valores.put(MediaStore.MediaColumns.DISPLAY_NAME, nome);
                            valores.put(MediaStore.MediaColumns.MIME_TYPE, PastaBaixador.mime(tipo));
                            valores.put(MediaStore.MediaColumns.RELATIVE_PATH, relativo);
                            valores.put(MediaStore.MediaColumns.IS_PENDING, 1);
                            destino = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, valores);
                            if (destino == null) {
                                call.reject("Não consegui criar o arquivo em Downloads.");
                                return;
                            }
                        }
                        long recebido = 0;
                        long ultimoAviso = 0;
                        byte[] buffer = new byte[64 * 1024];
                        try (InputStream entrada = conexao.getInputStream(); OutputStream saida = privada ? new FileOutputStream(parcial) : resolver.openOutputStream(destino)) {
                            if (saida == null) {
                                throw new java.io.IOException("Sem acesso para gravar o arquivo.");
                            }
                            int lidos;
                            while ((lidos = entrada.read(buffer)) != -1) {
                                if (ServicoDownload.CONTROLE.cancelado(chave)) {
                                    throw new java.io.IOException("cancelado");
                                }
                                saida.write(buffer, 0, lidos);
                                recebido += lidos;
                                long agora = System.currentTimeMillis();
                                if (agora - ultimoAviso > 250) {
                                    ultimoAviso = agora;
                                    JSObject evento = new JSObject();
                                    evento.put("id", id);
                                    evento.put("recebido", recebido);
                                    evento.put("total", total);
                                    notifyListeners("progresso", evento);
                                    ServicoDownload.atualizar(getContext(), "Baixando " + nome, recebido, total);
                                }
                            }
                        }
                        if (total > 0 && recebido != total) {
                            throw new java.io.IOException("Download incompleto (" + recebido + " de " + total + " bytes).");   // nunca aparece como concluído
                        }
                        if (privada) {
                            if (arquivoPrivado.exists() && !arquivoPrivado.delete()) {
                                throw new java.io.IOException("Não consegui substituir o arquivo antigo.");
                            }
                            if (!parcial.renameTo(arquivoPrivado)) {
                                throw new java.io.IOException("Não consegui concluir o arquivo.");
                            }
                        } else {
                            ContentValues pronto = new ContentValues();
                            pronto.put(MediaStore.MediaColumns.IS_PENDING, 0);
                            resolver.update(destino, pronto, null, null);
                        }
                        JSObject resultado = new JSObject();
                        resultado.put("privada", privada);
                        resultado.put("nome", nome);
                        resultado.put("pasta", relativo);
                        resultado.put("bytes", recebido);
                        call.resolve(resultado);
                    } catch (Exception erro) {
                        if (parcial != null) {
                            parcial.delete();
                        }
                        if (destino != null) {
                            try {
                                resolver.delete(destino, null, null);
                            } catch (Exception ignorado) {
                                // sem o que fazer: o arquivo incompleto fica marcado como pendente e o sistema o limpa
                            }
                        }
                        String motivo = erro.getMessage() == null ? erro.getClass().getSimpleName() : erro.getMessage();
                        call.reject("cancelado".equals(motivo) ? "cancelado" : "Falha ao baixar: " + motivo);
                    } finally {
                        if (conexao != null) {
                            conexao.disconnect();
                        }
                        if (ServicoDownload.CONTROLE.terminar(chave) == 0) {
                            ServicoDownload.parar(getContext());
                        }
                    }
                }
            }
        ).start();
    }

    /* Grava um arquivo gerado no próprio app (ZIP/TXT da tradução no celular), em partes, no mesmo lugar dos downloads.
       gravarInicio -> gravarParte (base64) -> gravarFim; qualquer erro apaga o arquivo incompleto. */
    private static final class Gravacao {
        OutputStream saida;
        Uri destino;
        File parcial;
        File arquivo;
        String nome;
        String relativo;
        long bytes;
    }

    private final Map<String, Gravacao> gravacoes = new HashMap<>();
    private int proximaGravacao = 0;

    @PluginMethod
    public synchronized void gravarInicio(PluginCall call) {
        String tipo = "txt".equalsIgnoreCase(call.getString("tipo", "zip")) ? "txt" : "zip";
        String pasta = PastaBaixador.obraSegura(call.getString("pasta", ""));
        boolean privada = Boolean.TRUE.equals(call.getBoolean("privada", false));
        String pedido = limpar(call.getString("nome", ""));
        Gravacao g = new Gravacao();
        g.nome = pedido.isEmpty() ? "baixador." + tipo : pedido;
        try {
            if (privada) {
                File dir = PastaBaixador.pastaPrivada(getContext().getFilesDir(), tipo, pasta);
                if (!dir.isDirectory() && !dir.mkdirs()) throw new java.io.IOException("Não consegui criar a pasta privada do app.");
                g.arquivo = new File(dir, g.nome);
                for (int i = 2; g.arquivo.exists(); i++) g.arquivo = new File(dir, i + " - " + g.nome);   // nunca substitui um arquivo
                g.nome = g.arquivo.getName();
                g.parcial = new File(dir, g.nome + ".part");
                g.saida = new FileOutputStream(g.parcial);
                g.relativo = "(privado, dentro do app)/" + tipo.toUpperCase() + "/" + pasta;
            } else {
                g.relativo = PastaBaixador.relativoPublico(tipo, pasta);
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, g.nome);
                v.put(MediaStore.MediaColumns.MIME_TYPE, PastaBaixador.mime(tipo));
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, g.relativo);
                v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                g.destino = getContext().getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (g.destino == null) throw new java.io.IOException("Não consegui criar o arquivo em Downloads.");
                g.saida = getContext().getContentResolver().openOutputStream(g.destino);
                if (g.saida == null) throw new java.io.IOException("Sem acesso para gravar o arquivo.");
            }
        } catch (Exception erro) {
            descartar(g);
            call.reject("Não consegui criar o arquivo: " + erro.getMessage());
            return;
        }
        String id = "g" + (++proximaGravacao);
        gravacoes.put(id, g);
        JSObject r = new JSObject();
        r.put("id", id);
        call.resolve(r);
    }

    @PluginMethod
    public synchronized void gravarParte(PluginCall call) {
        String id = call.getString("id", "");
        Gravacao g = gravacoes.get(id);
        if (g == null) { call.reject("Gravação inexistente."); return; }
        try {
            byte[] dados = Base64.decode(call.getString("dados", ""), Base64.DEFAULT);
            g.saida.write(dados);
            g.bytes += dados.length;
            call.resolve();
        } catch (Exception erro) {                                   // sem espaço, por exemplo: não fica arquivo pela metade
            gravacoes.remove(id);
            descartar(g);
            call.reject("Falha ao gravar: " + erro.getMessage());
        }
    }

    @PluginMethod
    public synchronized void gravarFim(PluginCall call) {
        Gravacao g = gravacoes.remove(call.getString("id", ""));
        if (g == null) { call.reject("Gravação inexistente."); return; }
        try {
            g.saida.close();
            if (g.destino != null) {
                ContentValues pronto = new ContentValues();
                pronto.put(MediaStore.MediaColumns.IS_PENDING, 0);
                getContext().getContentResolver().update(g.destino, pronto, null, null);
            } else if (!g.parcial.renameTo(g.arquivo)) {
                throw new java.io.IOException("Não consegui concluir o arquivo.");
            }
        } catch (Exception erro) {
            descartar(g);
            call.reject("Falha ao concluir o arquivo: " + erro.getMessage());
            return;
        }
        JSObject r = new JSObject();
        r.put("nome", g.nome);
        r.put("pasta", g.relativo);
        r.put("bytes", g.bytes);
        if (g.destino != null) r.put("uri", g.destino.toString());
        else r.put("caminho", g.arquivo.getAbsolutePath());
        call.resolve(r);
    }

    @PluginMethod
    public synchronized void gravarCancelar(PluginCall call) {
        Gravacao g = gravacoes.remove(call.getString("id", ""));
        if (g != null) descartar(g);
        call.resolve();
    }

    private void descartar(Gravacao g) {
        try { if (g.saida != null) g.saida.close(); } catch (Exception ignorado) { /* vai ser apagado */ }
        if (g.parcial != null) g.parcial.delete();
        if (g.destino != null) {
            try { getContext().getContentResolver().delete(g.destino, null, null); } catch (Exception ignorado) { /* fica pendente e o sistema limpa */ }
        }
    }

    /** Cancela o download em andamento desse id (o arquivo parcial é apagado pelo próprio download). */
    @PluginMethod
    public void cancelar(final PluginCall call) {
        ServicoDownload.CONTROLE.cancelar(call.getString("id", ""));
        call.resolve();
    }

    /**
     * Lote "Baixar todas as traduções": o download em si é o de sempre (baixarParaCache, um capítulo por vez, no JS); aqui só entra o
     * serviço em primeiro plano já existente, com o id "lote" no mesmo controle. O botão Cancelar da notificação marca "lote" como cancelado.
     */
    @PluginMethod
    public void iniciarLote(final PluginCall call) {
        ServicoDownload.CONTROLE.iniciar("lote");                       // false = já ativo (WebView recarregou): segue com o mesmo serviço
        ServicoDownload.iniciar(getContext(), call.getString("texto", "Baixando traduções…"));
        call.resolve();
    }

    @PluginMethod
    public void atualizarLote(final PluginCall call) {
        ServicoDownload.atualizar(getContext(), call.getString("texto", "Baixando traduções…"), call.getLong("recebido", 0L), call.getLong("total", 0L));
        JSObject r = new JSObject();
        r.put("cancelado", ServicoDownload.CONTROLE.cancelado("lote"));    // o JS consulta a cada capítulo
        call.resolve(r);
    }

    @PluginMethod
    public void finalizarLote(final PluginCall call) {
        if (ServicoDownload.CONTROLE.terminar("lote") == 0) {
            ServicoDownload.parar(getContext());
        }
        call.resolve();
    }

    /**
     * Atualização do app: baixa o APK do notebook (HTTPS, cabeçalho Authorization) para a pasta de cache e abre o instalador
     * do Android. O sistema sempre pede a confirmação do usuário ("Atualizar") e só aceita o APK se tiver a MESMA assinatura
     * do app instalado. Na primeira vez o Android pede para liberar "instalar apps desconhecidos" para o Baixador Leitor:
     * abrimos essa tela e rejeitamos com o código "permissao" (o app explica e o usuário toca de novo).
     */
    @PluginMethod
    public void instalarApk(final PluginCall call) {
        final String endereco = call.getString("url");
        final String id = call.getString("id", "apk");
        final JSObject cabecalhos = call.getObject("headers", new JSObject());
        if (endereco == null || !endereco.startsWith("https://")) {
            call.reject("Endereço inválido: só HTTPS.");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent tela = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
                tela.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(tela);
            } catch (Exception ignorado) {
                // sem a tela de permissão, o app só mostra a explicação
            }
            call.reject("permissao");
            return;
        }
        new Thread(
            new Runnable() {
                @Override
                public void run() {
                    HttpURLConnection conexao = null;
                    try {
                        File pasta = new File(getContext().getCacheDir(), "apk");
                        if (!pasta.isDirectory() && !pasta.mkdirs()) {
                            throw new java.io.IOException("Sem espaço para guardar o APK.");
                        }
                        File[] antigos = pasta.listFiles();
                        if (antigos != null) {
                            for (File antigo : antigos) {
                                antigo.delete();
                            }
                        }
                        File arquivo = new File(pasta, "atualizacao.apk");
                        conexao = (HttpURLConnection) new URL(endereco).openConnection();
                        conexao.setRequestMethod("GET");
                        conexao.setConnectTimeout(20000);
                        conexao.setReadTimeout(180000);
                        Iterator<String> chaves = cabecalhos.keys();
                        while (chaves.hasNext()) {
                            String chave = chaves.next();
                            conexao.setRequestProperty(chave, cabecalhos.getString(chave));
                        }
                        int status = conexao.getResponseCode();
                        if (status != 200) {
                            call.reject("O servidor respondeu " + status + ".");
                            return;
                        }
                        long total = conexao.getContentLengthLong();
                        long recebido = 0;
                        long ultimoAviso = 0;
                        byte[] buffer = new byte[64 * 1024];
                        try (InputStream entrada = conexao.getInputStream(); OutputStream saida = new FileOutputStream(arquivo)) {
                            int lidos;
                            while ((lidos = entrada.read(buffer)) != -1) {
                                saida.write(buffer, 0, lidos);
                                recebido += lidos;
                                long agora = System.currentTimeMillis();
                                if (agora - ultimoAviso > 250) {
                                    ultimoAviso = agora;
                                    JSObject evento = new JSObject();
                                    evento.put("id", id);
                                    evento.put("recebido", recebido);
                                    evento.put("total", total);
                                    notifyListeners("progresso", evento);
                                }
                            }
                        }
                        if (total > 0 && recebido != total) {
                            arquivo.delete();
                            throw new java.io.IOException("download incompleto");
                        }
                        try {
                            conferirAtualizacao(arquivo);
                        } catch (Conferencia.Recusa recusa) {
                            arquivo.delete();
                            call.reject(recusa.getMessage(), recusa.codigo);
                            return;
                        }
                        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".baixadorfp", arquivo);
                        Intent instalar = new Intent(Intent.ACTION_VIEW);
                        instalar.setDataAndType(uri, "application/vnd.android.package-archive");
                        instalar.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        getContext().startActivity(instalar);
                        JSObject resultado = new JSObject();
                        resultado.put("bytes", recebido);
                        call.resolve(resultado);
                    } catch (Exception erro) {
                        String motivo = erro.getMessage() == null ? erro.getClass().getSimpleName() : erro.getMessage();
                        call.reject("Falha ao baixar a atualização: " + motivo);
                    } finally {
                        if (conexao != null) {
                            conexao.disconnect();
                        }
                    }
                }
            }
        ).start();
    }

    // ------------------------------------------------------------------ conferência do APK antes de instalar

    private static String sha256(byte[] dados) throws java.security.NoSuchAlgorithmException {
        StringBuilder hex = new StringBuilder();
        for (byte b : java.security.MessageDigest.getInstance("SHA-256").digest(dados)) hex.append(String.format("%02x", b));
        return hex.toString();
    }

    /** Impressões digitais das assinaturas; historico=true inclui as anteriores da linhagem de rotação (como o Android faz ao atualizar). */
    private static java.util.Set<String> assinaturas(SigningInfo info, boolean historico) throws java.security.NoSuchAlgorithmException {
        java.util.Set<String> saida = new java.util.LinkedHashSet<>();
        if (info == null) return saida;
        Signature[] lista = historico && !info.hasMultipleSigners() ? info.getSigningCertificateHistory() : info.getApkContentsSigners();
        if (lista != null) for (Signature a : lista) saida.add(sha256(a.toByteArray()));
        return saida;
    }

    /** Lê o APK baixado como o Android lê (pacote, versionCode, assinatura) e compara com o app instalado. */
    private void conferirAtualizacao(File apk) throws Conferencia.Recusa {
        try {
            PackageManager pm = getContext().getPackageManager();
            PackageInfo novo = pm.getPackageArchiveInfo(apk.getAbsolutePath(), PackageManager.GET_SIGNING_CERTIFICATES);
            if (novo == null) {
                throw new Conferencia.Recusa("APK_INVALIDO", "O arquivo baixado não é um APK válido (corrompido ou incompleto). Tente baixar de novo.");
            }
            PackageInfo atual = pm.getPackageInfo(getContext().getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
            Conferencia.verificar(atual.packageName, atual.getLongVersionCode(), assinaturas(atual.signingInfo, false),
                novo.packageName, novo.getLongVersionCode(), assinaturas(novo.signingInfo, true));
        } catch (Conferencia.Recusa recusa) {
            throw recusa;
        } catch (Exception erro) {
            throw new Conferencia.Recusa("CONFERENCIA", "Não consegui conferir o APK baixado: " + erro.getClass().getSimpleName() + ".");
        }
    }

    /** Pacote, versão e impressão digital da assinatura do app instalado (aparece em Ajustes, para comparar com a chave do GitHub). */
    @PluginMethod
    public void infoApp(PluginCall call) {
        try {
            PackageInfo p = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
            java.util.Set<String> a = assinaturas(p.signingInfo, false);
            JSObject r = new JSObject();
            r.put("pacote", p.packageName);
            r.put("versionCode", p.getLongVersionCode());
            r.put("versionName", p.versionName);
            r.put("assinatura", a.isEmpty() ? "" : Conferencia.curta(a.iterator().next()));
            call.resolve(r);
        } catch (Exception erro) {
            call.reject("Não consegui ler os dados do app.");
        }
    }

    // ------------------------------------------------------------------ rede nativa (fora do WebView)

    private Map<String, String> cabecalhosDe(PluginCall call) {
        Map<String, String> mapa = new HashMap<>();
        JSObject h = call.getObject("headers", new JSObject());
        Iterator<String> chaves = h.keys();
        while (chaves.hasNext()) {
            String chave = chaves.next();
            mapa.put(chave, h.getString(chave));
        }
        return mapa;
    }

    private static void rejeitar(PluginCall call, Rede.Falha f) {
        call.reject(f.getMessage(), f.codigo);
    }

    /** GET com o corpo na memória (JSON; imagem pequena em base64 com binario=true). Qualquer status HTTP volta em "status". */
    @PluginMethod
    public void requisitar(final PluginCall call) {
        final String endereco = call.getString("url");
        final boolean binario = Boolean.TRUE.equals(call.getBoolean("binario", false));
        final int limite = call.getInt("limite", 20000);
        final Map<String, String> cabecalhos = cabecalhosDe(call);
        if (endereco == null || !endereco.startsWith("https://")) {
            call.reject("Endereço inválido: só HTTPS.", "ENDERECO");
            return;
        }
        new Thread(
            new Runnable() {
                @Override
                public void run() {
                    try {
                        Rede.Resposta r = Rede.obter(endereco, cabecalhos, limite, 32L * 1024 * 1024);
                        JSObject saida = new JSObject();
                        saida.put("status", r.status);
                        saida.put("tipo", r.tipo);
                        saida.put("corpo", binario ? Base64.encodeToString(r.corpo, Base64.NO_WRAP) : new String(r.corpo, java.nio.charset.StandardCharsets.UTF_8));
                        call.resolve(saida);
                    } catch (Rede.Falha f) {
                        rejeitar(call, f);
                    }
                }
            }
        ).start();
    }

    /** GET para um arquivo na pasta de cache do app (o app lê depois pelo endereço do Capacitor e chama apagarCache). */
    @PluginMethod
    public void baixarParaCache(final PluginCall call) {
        final String endereco = call.getString("url");
        final String id = call.getString("id", "");
        final Map<String, String> cabecalhos = cabecalhosDe(call);
        if (endereco == null || !endereco.startsWith("https://")) {
            call.reject("Endereço inválido: só HTTPS.", "ENDERECO");
            return;
        }
        new Thread(
            new Runnable() {
                @Override
                public void run() {
                    File pasta = new File(getContext().getCacheDir(), "dl");
                    if (!pasta.isDirectory() && !pasta.mkdirs()) {
                        call.reject("Sem espaço para guardar o download.", "ESPACO");
                        return;
                    }
                    File[] antigos = pasta.listFiles();
                    if (antigos != null) {
                        for (File antigo : antigos) {
                            if (System.currentTimeMillis() - antigo.lastModified() > 3600_000L) antigo.delete();
                        }
                    }
                    File arquivo = new File(pasta, "d" + System.nanoTime() + ".bin");
                    // registra no controle: "cancelar" (botão do app ou da notificação) interrompe ESTE download na hora, sem esperar o capítulo acabar
                    final boolean registrado = ServicoDownload.CONTROLE.iniciar(id);
                    try {
                        long bytes = Rede.baixar(endereco, cabecalhos, arquivo, 120000, new Rede.Progresso() {
                            @Override
                            public void aoReceber(long recebido, long total) {
                                JSObject evento = new JSObject();
                                evento.put("id", id);
                                evento.put("recebido", recebido);
                                evento.put("total", total);
                                notifyListeners("progresso", evento);
                            }
                        }, new Rede.Cancelado() {
                            @Override
                            public boolean sim() {
                                return registrado && ServicoDownload.CONTROLE.cancelado(id);
                            }
                        });
                        JSObject saida = new JSObject();
                        saida.put("caminho", arquivo.getAbsolutePath());
                        saida.put("bytes", bytes);
                        call.resolve(saida);
                    } catch (Rede.Falha f) {
                        rejeitar(call, f);
                    } finally {
                        if (registrado) {
                            ServicoDownload.CONTROLE.terminar(id);
                        }
                    }
                }
            }
        ).start();
    }

    @PluginMethod
    public void apagarCache(PluginCall call) {
        String caminho = call.getString("caminho", "");
        try {
            File pasta = new File(getContext().getCacheDir(), "dl").getCanonicalFile();
            File alvo = new File(caminho).getCanonicalFile();
            if (alvo.getParentFile() != null && alvo.getParentFile().equals(pasta)) alvo.delete();   // só apaga dentro de cache/dl
        } catch (java.io.IOException ignorado) {
            // arquivo temporário: o próximo download limpa o que sobrou
        }
        call.resolve();
    }

    // ------------------------------------------------------------------ pasta Baixador: preparar, listar, abrir, compartilhar, copiar
    // Públicos: MediaStore em Download/Baixador/{ZIPs|TXT}/<obra>/ (sem permissão de armazenamento). Privados: getFilesDir()/Baixador/...,
    // fora do alcance de outros apps e do app Arquivos; só saem do app por abrir/compartilhar/copiar, que o JS só oferece com a área privada aberta.

    private static final String PREFIXO_MEDIA = MediaStore.Downloads.EXTERNAL_CONTENT_URI.toString();
    private static final int LIMITE_COPIA = 500 * 1024;

    /** Cria Download/Baixador com um LEIA-ME.txt (a pasta só passa a existir no MediaStore quando há um arquivo nela). Idempotente. */
    @PluginMethod
    public void prepararPasta(final PluginCall call) {
        try {
            ContentResolver r = getContext().getContentResolver();
            boolean existe = false;
            try (android.database.Cursor c = r.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, new String[] {MediaStore.MediaColumns._ID},
                MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?", new String[] {"LEIA-ME.txt", PastaBaixador.RAIZ_PUBLICA + "/"}, null)) {
                existe = c != null && c.moveToFirst();
            }
            boolean criada = false;
            if (!existe) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, "LEIA-ME.txt");
                v.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, PastaBaixador.RAIZ_PUBLICA);
                Uri u = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (u == null) {
                    call.reject("O Android não deixou criar Download/Baixador.", "PASTA");
                    return;
                }
                try (OutputStream o = r.openOutputStream(u)) {
                    o.write(PastaBaixador.leiaMe().getBytes(java.nio.charset.StandardCharsets.UTF_8));
                }
                criada = true;
            }
            JSObject saida = new JSObject();
            saida.put("pasta", PastaBaixador.RAIZ_PUBLICA);
            saida.put("criada", criada);
            call.resolve(saida);
        } catch (Exception erro) {
            call.reject("Não consegui preparar a pasta: " + (erro.getMessage() == null ? erro.getClass().getSimpleName() : erro.getMessage()), "PASTA");
        }
    }

    /** Lista os arquivos que ESTE app salvou (o Android só mostra ao app os arquivos que ele mesmo criou). privada=true lista a área interna. */
    @PluginMethod
    public void listar(final PluginCall call) {
        boolean privada = Boolean.TRUE.equals(call.getBoolean("privada", false));
        com.getcapacitor.JSArray lista = new com.getcapacitor.JSArray();
        try {
            if (privada) {
                File raiz = new File(getContext().getFilesDir(), "Baixador");
                for (String tipo : new String[] {"ZIPs", "TXT"}) {
                    File[] obras = new File(raiz, tipo).listFiles();
                    if (obras == null) continue;
                    for (File obra : obras) {
                        File[] arqs = obra.listFiles();
                        if (arqs == null) continue;
                        for (File f : arqs) {
                            if (!f.isFile() || f.getName().endsWith(".part")) continue;
                            JSObject o = new JSObject();
                            o.put("nome", f.getName()); o.put("obra", obra.getName()); o.put("tipo", tipo.equals("TXT") ? "txt" : "zip");
                            o.put("bytes", f.length()); o.put("data", f.lastModified()); o.put("privada", true); o.put("caminho", f.getAbsolutePath());
                            lista.put(o);
                        }
                    }
                }
            } else {
                try (android.database.Cursor c = getContext().getContentResolver().query(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    new String[] {MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.RELATIVE_PATH, MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_MODIFIED},
                    MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?", new String[] {PastaBaixador.RAIZ_PUBLICA + "/%"}, MediaStore.MediaColumns.DATE_MODIFIED + " DESC")) {
                    while (c != null && c.moveToNext()) {
                        String rel = c.getString(2) == null ? "" : c.getString(2);
                        String[] partes = rel.split("/");                       // Download, Baixador, TXT|ZIPs, <obra>
                        if (partes.length < 4 || (!partes[2].equals("TXT") && !partes[2].equals("ZIPs"))) continue;
                        JSObject o = new JSObject();
                        o.put("nome", c.getString(1)); o.put("obra", partes[3]); o.put("tipo", partes[2].equals("TXT") ? "txt" : "zip");
                        o.put("bytes", c.getLong(3)); o.put("data", c.getLong(4) * 1000L); o.put("privada", false);
                        o.put("uri", android.content.ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, c.getLong(0)).toString());
                        lista.put(o);
                    }
                }
            }
        } catch (Exception erro) {
            call.reject("Não consegui listar os arquivos: " + erro.getClass().getSimpleName(), "LISTAR");
            return;
        }
        JSObject saida = new JSObject();
        saida.put("arquivos", lista);
        call.resolve(saida);
    }

    /** Endereço que outro app pode ler: MediaStore (público) ou FileProvider (privado). Só aceita o que este plugin criou. */
    private Uri uriDe(PluginCall call) {
        String uri = call.getString("uri");
        if (uri != null && !uri.isEmpty()) {
            return uri.startsWith(PREFIXO_MEDIA + "/") ? Uri.parse(uri) : null;
        }
        String caminho = call.getString("caminho");
        if (caminho == null || caminho.isEmpty()) return null;
        File f = new File(caminho);
        if (!PastaBaixador.dentroDaRaizPrivada(getContext().getFilesDir(), f) || !f.isFile()) return null;
        return FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".baixadorfp", f);
    }

    private static String mimeDe(String nome) {
        return nome != null && nome.toLowerCase().endsWith(".txt") ? "text/plain" : "application/zip";
    }

    @PluginMethod
    public void abrir(PluginCall call) {
        Uri uri = uriDe(call);
        if (uri == null) { call.reject("Arquivo inválido.", "ARQUIVO"); return; }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, mimeDe(call.getString("nome")));
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception erro) {
            call.reject("Nenhum app para abrir este arquivo.", "SEM_APP");
        }
    }

    @PluginMethod
    public void compartilhar(PluginCall call) {
        Uri uri = uriDe(call);
        if (uri == null) { call.reject("Arquivo inválido.", "ARQUIVO"); return; }
        try {
            Intent i = new Intent(Intent.ACTION_SEND);
            i.setType(mimeDe(call.getString("nome")));
            i.putExtra(Intent.EXTRA_STREAM, uri);
            i.setClipData(android.content.ClipData.newRawUri("", uri));
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent escolha = Intent.createChooser(i, "Compartilhar");
            escolha.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(escolha);
            call.resolve();
        } catch (Exception erro) {
            call.reject("Não consegui compartilhar.", "SEM_APP");
        }
    }

    /** Copia o conteúdo do TXT salvo para a área de transferência (lido do arquivo, não de um campo de texto). */
    @PluginMethod
    public void copiarTexto(PluginCall call) {
        Uri uri = uriDe(call);
        if (uri == null) { call.reject("Arquivo inválido.", "ARQUIVO"); return; }
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
            byte[] b = new byte[16 * 1024];
            int n;
            while (in != null && (n = in.read(b)) != -1) {
                buf.write(b, 0, n);
                if (buf.size() > LIMITE_COPIA) { call.reject("Texto grande demais para copiar; use Compartilhar.", "TAMANHO"); return; }
            }
            android.content.ClipboardManager cm = (android.content.ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(android.content.ClipData.newPlainText("Baixador", new String(buf.toByteArray(), java.nio.charset.StandardCharsets.UTF_8)));
            JSObject r = new JSObject();
            r.put("bytes", buf.size());
            call.resolve(r);
        } catch (Exception erro) {
            call.reject("Não consegui copiar.", "COPIAR");
        }
    }

    /** Abre o app de Downloads do sistema (o app Arquivos), onde está a pasta Baixador. */
    @PluginMethod
    public void abrirPasta(PluginCall call) {
        try {
            Intent i = new Intent(android.app.DownloadManager.ACTION_VIEW_DOWNLOADS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception erro) {
            call.reject("Não consegui abrir o app Arquivos.", "SEM_APP");
        }
    }

    // ------------------------------------------------------------------ configuração guardada fora do WebView
    // O localStorage do WebView pode ser limpo pelo sistema (pouco espaço, "limpar dados"); isto fica em SharedPreferences privado do app
    // (allowBackup=false: não vai para a nuvem).

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences("baixador-conexao", Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void guardarConfig(PluginCall call) {
        String valor = call.getString("valor");
        if (valor == null) {
            call.reject("Sem valor.", "ARGUMENTO");
            return;
        }
        boolean ok = prefs().edit().putString("conexao", valor).commit();
        if (!ok) {
            call.reject("Não consegui gravar a conexão.", "GRAVAR");
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void lerConfig(PluginCall call) {
        JSObject saida = new JSObject();
        saida.put("valor", prefs().getString("conexao", ""));
        call.resolve(saida);
    }

    @PluginMethod
    public void apagarConfig(PluginCall call) {
        prefs().edit().remove("conexao").commit();
        call.resolve();
    }
}
