package com.baixador.salvar;

import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;

import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;

/** Ponte do app para o {@link Cofre}, em files/biblioteca (área privada: fora de Download/, sem backup do Android). */
@CapacitorPlugin(name = "Biblioteca")
public class BibliotecaPlugin extends Plugin {

    private Cofre cofre;

    @Override
    public void load() {
        cofre = new Cofre(new File(getContext().getFilesDir(), "biblioteca"));
        cofre.limparIncompletas();
    }

    /** Texto desenhado de capítulo que saiu da biblioteca não serve mais. */
    private void aparar() {
        String[] pastas = cofre.raiz().list();
        textos().aparar(new HashSet<>(Arrays.asList(pastas == null ? new String[0] : pastas)), Long.MAX_VALUE, null);
    }

    private CacheFalas textos() { return new CacheFalas(new File(getContext().getFilesDir(), "leitor-cache")); }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = new JSObject();
        r.put("base", cofre.raiz().getAbsolutePath());
        r.put("usado", cofre.tamanho() + textos().tamanho());
        r.put("livre", cofre.livre());
        call.resolve(r);
    }

    @PluginMethod
    public void nova(PluginCall call) {
        String id = call.getString("id");
        if (id == null) { call.reject("id ausente"); return; }
        try { call.resolve(new JSObject().put("pasta", cofre.nova(id))); } catch (IOException e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void gravar(PluginCall call) {
        try {
            String dados = call.getString("base64"), sha = call.getString("sha256");
            if (dados == null || sha == null) { call.reject("dados ausentes"); return; }
            cofre.gravar(call.getString("pasta"), call.getString("nome"), sha, Base64.decode(dados, Base64.DEFAULT));
            call.resolve();
        } catch (IOException | IllegalArgumentException e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void confirmar(PluginCall call) {
        try {
            cofre.confirmar(call.getString("pasta"), textos(call, "nomes"), textos(call, "shas"));
            call.resolve();
        } catch (IOException | JSONException e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void conferir(PluginCall call) {
        call.resolve(new JSObject().put("ok", cofre.conferir(call.getString("pasta"), false)));
    }

    @PluginMethod
    public void apagar(PluginCall call) {
        try { cofre.apagar(call.getString("pasta")); aparar(); call.resolve(); } catch (IOException e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void apagarTudo(PluginCall call) {
        cofre.apagarTudo();
        aparar();
        call.resolve();
    }

    @PluginMethod
    public void limparOrfas(PluginCall call) {
        try {
            JSArray usadas = call.getArray("usadas");
            if (usadas == null) { call.reject("lista ausente"); return; }
            List<String> l = usadas.toList();
            call.resolve(new JSObject().put("apagadas", cofre.limparOrfas(l)));
        } catch (JSONException e) {
            call.reject(e.getMessage());
        }
    }

    private static String[] textos(PluginCall call, String nome) throws JSONException {
        JSArray a = call.getArray(nome);
        if (a == null) throw new JSONException("lista ausente: " + nome);
        String[] r = new String[a.length()];
        for (int i = 0; i < r.length; i++) r[i] = a.getString(i);
        return r;
    }
}
