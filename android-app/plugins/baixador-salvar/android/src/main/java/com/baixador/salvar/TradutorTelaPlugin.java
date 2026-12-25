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
import com.google.android.gms.tasks.Tasks;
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

    @PluginMethod
    public void traduzir(final PluginCall call) {
        final String imagem = call.getString("imagem");
        final String de = call.getString("origem", "en");
        if (imagem == null || !(de.equals("en") || de.equals("ja") || de.equals("ko") || de.equals("zh"))) {
            call.reject("Pedido de tradução inválido.");
            return;
        }
        fila.execute(() -> {
            Bitmap bitmap = null;
            String etapa = "preparar";
            try {
                byte[] bytes = Base64.decode(imagem, Base64.DEFAULT);
                bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                if (bitmap == null) { call.reject("Não consegui ler a imagem."); return; }
                preparar(de);
                etapa = "ler o texto";
                Text lido = Tasks.await(leitor.process(InputImage.fromBitmap(bitmap, 0)), 60, TimeUnit.SECONDS);
                JSArray blocos = new JSArray();
                for (Text.TextBlock bloco : lido.getTextBlocks()) {
                    Rect r = bloco.getBoundingBox();
                    List<String> linhas = new ArrayList<>();
                    for (Text.Line linha : bloco.getLines()) linhas.add(linha.getText());
                    String texto = TextoTela.juntar(linhas, de);
                    if (r == null || texto.isEmpty()) continue;
                    if (!modeloPronto) {                                       // baixa o modelo do idioma só na 1ª vez
                        etapa = "baixar o idioma (precisa de internet na 1ª vez)";
                        Tasks.await(tradutor.downloadModelIfNeeded(), 180, TimeUnit.SECONDS);
                        modeloPronto = true;
                    }
                    etapa = "traduzir";
                    JSObject b = new JSObject();
                    b.put("x", r.left);
                    b.put("y", r.top);
                    b.put("w", r.width());
                    b.put("h", r.height());
                    b.put("texto", Tasks.await(tradutor.translate(texto), 30, TimeUnit.SECONDS));
                    blocos.put(b);
                }
                JSObject resposta = new JSObject();
                resposta.put("blocos", blocos);
                resposta.put("lidos", lido.getTextBlocks().size());
                call.resolve(resposta);
            } catch (Throwable e) {                                             // Error também (biblioteca nativa ausente), senão a tela fica em "Traduzindo…"
                Throwable causa = e.getCause() != null ? e.getCause() : e;   // a mensagem do ML Kit diz o motivo, não traz o texto da obra
                call.reject("Falhou ao " + etapa + ": " + causa.getClass().getSimpleName() + " " + causa.getMessage());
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
