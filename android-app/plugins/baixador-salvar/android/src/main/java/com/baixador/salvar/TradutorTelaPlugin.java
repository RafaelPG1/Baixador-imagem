package com.baixador.salvar;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Rect;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.tasks.Task;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.common.model.RemoteModelManager;
import com.google.mlkit.nl.translate.TranslateRemoteModel;
import com.google.mlkit.nl.translate.TranslateLanguage;
import com.google.mlkit.nl.translate.Translation;
import com.google.mlkit.nl.translate.Translator;
import com.google.mlkit.nl.translate.TranslatorOptions;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions;
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions;
import com.google.mlkit.vision.text.korean.KoreanTextRecognizerOptions;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Tradução do trecho visível da leitura, toda no aparelho (ML Kit): a imagem não sai do celular.
 * Nada é gravado em disco nem vai para o log (as obras podem ser privadas).
 */
@CapacitorPlugin(name = "TradutorTela")
public class TradutorTelaPlugin extends Plugin {

    private final ExecutorService fila = Executors.newSingleThreadExecutor();   // um OCR por vez; leitor e tradutor só são tocados aqui
    private String origem = "";
    private TextRecognizer leitor;
    private Translator tradutor;
    private boolean modeloPronto;
    /* Diagnóstico: por onde o pedido passou (só etapas, contagens e tempos; nunca o texto da obra). */
    private final StringBuffer trilha = new StringBuffer();
    private volatile String etapa = "parado";
    private volatile long desde = System.currentTimeMillis();

    private void marcar(String nova) {
        etapa = nova;
        if (trilha.length() < 4000) trilha.append(System.currentTimeMillis() - desde).append(" ms  ").append(nova).append('\n');
    }

    /** Responde mesmo com a fila presa: mostra em que etapa o pedido parou. */
    @PluginMethod
    public void estado(final PluginCall call) {
        JSObject r = new JSObject();
        r.put("versao", "diag-3");
        r.put("etapa", etapa);
        r.put("trilha", trilha.toString());
        call.resolve(r);
    }

    @PluginMethod
    public void traduzir(final PluginCall call) {
        final String imagem = call.getString("imagem");
        final String de = call.getString("origem", "en");
        if (imagem == null || !(de.equals("en") || de.equals("ja") || de.equals("ko") || de.equals("zh"))) {
            call.reject("Pedido de tradução inválido.");
            return;
        }
        trilha.setLength(0);
        desde = System.currentTimeMillis();
        marcar("Java recebeu o pedido (" + imagem.length() / 1024 + " KB)");
        fila.execute(() -> {
            Bitmap bitmap = null;
            try {
                marcar("abrir a imagem");
                byte[] bytes = Base64.decode(imagem, Base64.DEFAULT);
                bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                if (bitmap == null) { marcar("imagem inválida"); call.reject("Não consegui ler a imagem."); return; }
                marcar("iniciar o OCR, imagem " + bitmap.getWidth() + "x" + bitmap.getHeight());
                preparar(de);
                marcar("OCR lendo");
                Text lido = Tasks.await(leitor.process(InputImage.fromBitmap(bitmap, 0)), 60, TimeUnit.SECONDS);
                marcar("OCR leu " + lido.getTextBlocks().size() + " bloco(s), " + lido.getText().length() + " caracteres");
                List<JSObject> achados = new ArrayList<>();
                List<String> originais = new ArrayList<>();
                List<Task<String>> traducoes = new ArrayList<>();   // todos de uma vez: mais rápido que um por um
                List<Text.TextBlock> ordem = new ArrayList<>();
                for (Text.TextBlock bloco : lido.getTextBlocks()) if (bloco.getBoundingBox() != null) ordem.add(bloco);
                Collections.sort(ordem, (a, b) -> a.getBoundingBox().top - b.getBoundingBox().top);
                int[][] caixas = new int[ordem.size()][];
                for (int i = 0; i < caixas.length; i++) {
                    Rect r = ordem.get(i).getBoundingBox();
                    List<Integer> alturas = new ArrayList<>();
                    for (Text.Line linha : ordem.get(i).getLines()) if (linha.getBoundingBox() != null) alturas.add(linha.getBoundingBox().height());
                    Collections.sort(alturas);
                    caixas[i] = new int[] {r.left, r.top, r.width(), r.height(), alturas.isEmpty() ? r.height() : alturas.get(alturas.size() / 2)};
                }
                int[] grupo = TextoTela.agrupar(caixas);
                for (int g = 0; g < ordem.size(); g++) {
                    List<String> linhas = new ArrayList<>();
                    JSArray retangulos = new JSArray();
                    Rect r = null;
                    for (int i = g; i < ordem.size(); i++) {
                        if (grupo[i] != g) continue;
                        if (r == null) r = new Rect(ordem.get(i).getBoundingBox());
                        else r.union(ordem.get(i).getBoundingBox());
                        for (Text.Line linha : ordem.get(i).getLines()) {
                            linhas.add(linha.getText());
                            Rect l = linha.getBoundingBox();
                            if (l != null) retangulos.put(new JSArray().put(l.left).put(l.top).put(l.width()).put(l.height()));
                        }
                    }
                    if (r == null) continue;                                  // bloco já juntado a um anterior
                    String texto = TextoTela.juntar(linhas, de);
                    if (texto.isEmpty() || retangulos.length() == 0) continue;
                    if (!modeloPronto) {                                       // baixa o modelo do idioma só na 1ª vez
                        marcar("conferir os idiomas no aparelho");
                        StringBuilder tem = new StringBuilder();
                        for (TranslateRemoteModel m : Tasks.await(RemoteModelManager.getInstance().getDownloadedModels(TranslateRemoteModel.class), 15, TimeUnit.SECONDS)) tem.append(m.getLanguage()).append(' ');
                        marcar("idiomas no aparelho: " + (tem.length() == 0 ? "nenhum" : tem.toString()));
                        marcar("baixar o idioma (precisa de internet na 1ª vez)");
                        Tasks.await(tradutor.downloadModelIfNeeded(), 180, TimeUnit.SECONDS);
                        modeloPronto = true;
                        marcar("idioma pronto");
                    }
                    JSObject b = new JSObject();
                    b.put("x", r.left);
                    b.put("y", r.top);
                    b.put("w", r.width());
                    b.put("h", r.height());
                    b.put("linhas", retangulos);
                    b.put("caixaAlta", TextoTela.caixaAlta(linhas));
                    originais.add(texto);
                    achados.add(b);
                    traducoes.add(tradutor.translate(texto));
                }
                marcar("enviar " + traducoes.size() + " texto(s) ao tradutor");
                if (!traducoes.isEmpty()) Tasks.await(Tasks.whenAll(traducoes), 30, TimeUnit.SECONDS);
                int devolvidos = 0;
                for (Task<String> t : traducoes) devolvidos += t.getResult().length();
                marcar("tradutor devolveu " + devolvidos + " caracteres");
                JSArray blocos = new JSArray();
                for (int i = 0; i < achados.size(); i++) {
                    // devolvido igual (ruído do OCR no desenho, nome, onomatopeia): não há o que redesenhar, fica o original
                    if (traducoes.get(i).getResult().equalsIgnoreCase(originais.get(i))) continue;
                    achados.get(i).put("texto", traducoes.get(i).getResult());
                    blocos.put(achados.get(i));
                }
                JSObject resposta = new JSObject();
                resposta.put("blocos", blocos);
                resposta.put("lidos", lido.getTextBlocks().size());
                marcar("resposta enviada ao leitor");
                call.resolve(resposta);
            } catch (Throwable e) {                                             // Error também (biblioteca nativa ausente), senão a tela fica em "Traduzindo…"
                Throwable causa = e.getCause() != null ? e.getCause() : e;   // a mensagem do ML Kit diz o motivo, não traz o texto da obra
                String onde = etapa, erro = causa.getClass().getSimpleName() + " " + causa.getMessage();
                marcar("FALHA em '" + onde + "': " + erro);
                call.reject("Falhou em '" + onde + "': " + erro);
            } finally {
                if (bitmap != null) bitmap.recycle();
            }
        });
    }

    /** Solta os modelos da memória quando a tradução é desligada. */
    @PluginMethod
    public void liberar(final PluginCall call) {
        fila.execute(() -> { fechar(); call.resolve(); });
    }

    @Override
    protected void handleOnDestroy() {
        fila.execute(this::fechar);
        fila.shutdown();
    }

    private void preparar(String de) {
        if (de.equals(origem)) return;
        fechar();
        switch (de) {
            case "ja": leitor = TextRecognition.getClient(new JapaneseTextRecognizerOptions.Builder().build()); break;
            case "ko": leitor = TextRecognition.getClient(new KoreanTextRecognizerOptions.Builder().build()); break;
            case "zh": leitor = TextRecognition.getClient(new ChineseTextRecognizerOptions.Builder().build()); break;
            default: leitor = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
        }
        String idioma = de.equals("ja") ? TranslateLanguage.JAPANESE : de.equals("ko") ? TranslateLanguage.KOREAN
                : de.equals("zh") ? TranslateLanguage.CHINESE : TranslateLanguage.ENGLISH;
        tradutor = Translation.getClient(new TranslatorOptions.Builder()
                .setSourceLanguage(idioma).setTargetLanguage(TranslateLanguage.PORTUGUESE).build());
        origem = de;
    }

    private void fechar() {
        if (leitor != null) leitor.close();
        if (tradutor != null) tradutor.close();
        leitor = null;
        tradutor = null;
        modeloPronto = false;
        origem = "";
    }
}
