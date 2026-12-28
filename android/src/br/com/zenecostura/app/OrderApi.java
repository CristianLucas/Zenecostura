package br.com.zenecostura.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

final class OrderApi {
    private final String base;
    private final String token;

    OrderApi(String base, String token) {
        this.base = base;
        this.token = token;
    }

    static String normalizeUrl(String input) {
        URI uri = URI.create(input.trim());
        String host = uri.getHost();
        boolean https = "https".equalsIgnoreCase(uri.getScheme());
        boolean emulator = "http".equalsIgnoreCase(uri.getScheme()) && "10.0.2.2".equals(host);
        if (host == null || (!https && !emulator) || uri.getUserInfo() != null || uri.getQuery() != null
                || uri.getFragment() != null || !(uri.getPath().isEmpty() || uri.getPath().equals("/"))) {
            throw new IllegalArgumentException("Informe o endereço HTTPS da API, sem caminho adicional.");
        }
        return uri.getScheme() + "://" + uri.getRawAuthority();
    }

    JSONObject call(String method, String path, JSONObject body) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) URI.create(base + path).toURL().openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(12000);
            connection.setRequestMethod(method);
            connection.setRequestProperty("Authorization", "Bearer " + token);
            connection.setRequestProperty("Accept", "application/json");
            if (body != null) {
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(bytes.length);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(bytes);
                }
            }
            int status = connection.getResponseCode();
            boolean success = status >= 200 && status < 300;
            if (status == 401) throw new IOException("Confira o código de acesso nas configurações.");
            try (InputStream input = success ? connection.getInputStream() : connection.getErrorStream()) {
                if (input == null) throw new IOException("A API respondeu com erro " + status + ".");
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                byte[] buffer = new byte[4096];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    if (output.size() + count > 128 * 1024) throw new IOException("Resposta da API muito grande.");
                    output.write(buffer, 0, count);
                }
                JSONObject response;
                try {
                    response = new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
                } catch (org.json.JSONException exception) {
                    throw new IOException("O endereço informado não retornou uma resposta válida da API.");
                }
                if (!success) throw new IOException(response.optString("error", "Falha na API."));
                return response;
            }
        } finally {
            connection.disconnect();
        }
    }
}
