package br.com.zenecostura.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final int BACKGROUND = Color.rgb(248, 244, 239);
    private static final int INK = Color.rgb(46, 34, 31);
    private static final int ACCENT = Color.rgb(117, 73, 63);
    private static final int MUTED = Color.rgb(98, 75, 68);
    private static final String[] STATUS = {"recebido", "em_andamento", "pronto", "entregue"};
    private static final String[] STATUS_LABEL = {"Recebido", "Em andamento", "Pronto", "Entregue"};
    private static final DateTimeFormatter DISPLAY_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy", new Locale("pt", "BR"));

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private SharedPreferences settings;
    private LinearLayout orderList;
    private TextView feedback;
    private Button add;
    private Button more;
    private String nextBefore;
    private boolean loading;

    @Override public void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        settings = getSharedPreferences("connection", MODE_PRIVATE);

        LinearLayout root = column();
        root.setPadding(dp(20), dp(15), dp(20), dp(12));
        root.setBackgroundColor(BACKGROUND);
        setContentView(root);

        LinearLayout heading = row();
        TextView title = text("Zenecostura", 29, INK, true);
        heading.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        Button configure = button("Conexão", false);
        configure.setOnClickListener(view -> configure());
        heading.addView(configure);
        root.addView(heading);

        LinearLayout listHeading = row();
        listHeading.addView(text("Encomendas", 21, INK, true), new LinearLayout.LayoutParams(0, -2, 1));
        Button refresh = button("Atualizar", false);
        refresh.setOnClickListener(view -> loadOrders(false));
        listHeading.addView(refresh);
        root.addView(listHeading);

        feedback = text("", 14, MUTED, false);
        feedback.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        root.addView(feedback);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout scrollBody = column();
        orderList = column();
        scrollBody.addView(orderList);
        more = button("Carregar mais", false);
        more.setVisibility(View.GONE);
        more.setOnClickListener(view -> loadOrders(true));
        scrollBody.addView(more);
        scroll.addView(scrollBody);
        root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));

        add = button("Nova encomenda", true);
        add.setOnClickListener(view -> orderDialog(null));
        root.addView(add, new LinearLayout.LayoutParams(-1, dp(52)));
        loadOrders(false);
    }

    private OrderApi api() {
        return new OrderApi(settings.getString("url", ""), settings.getString("token", ""));
    }

    private boolean connected() {
        return settings.contains("url") && settings.contains("token");
    }

    private void loadOrders(boolean append) {
        if (loading || (append && nextBefore == null)) return;
        add.setEnabled(connected());
        if (!connected()) {
            feedback.setText("Use Conexão para informar o endereço e o código de acesso.");
            return;
        }
        loading = true;
        more.setEnabled(false);
        feedback.setText("Carregando encomendas…");
        String path = "/v1/orders" + (append ? "?before=" + nextBefore : "");
        OrderApi client = api();
        run(() -> client.call("GET", path, null), result -> {
            loading = false;
            more.setEnabled(true);
            if (!append) orderList.removeAllViews();
            JSONArray orders = result.optJSONArray("orders");
            if (orders != null) {
                for (int index = 0; index < orders.length(); index++) {
                    JSONObject order = orders.optJSONObject(index);
                    if (order != null) showOrder(order);
                }
            }
            nextBefore = result.isNull("nextBefore") ? null : result.optString("nextBefore", null);
            more.setVisibility(nextBefore == null ? View.GONE : View.VISIBLE);
            feedback.setText(orderList.getChildCount() == 0 ? "Nenhuma encomenda cadastrada." : "");
        }, error -> {
            loading = false;
            more.setEnabled(true);
            feedback.setText(error);
        });
    }

    private void showOrder(JSONObject order) {
        LinearLayout card = column();
        card.setPadding(dp(16), dp(14), dp(16), dp(12));
        card.setBackground(background(Color.WHITE, 14));
        card.addView(text("#" + order.optLong("id") + "   " + order.optString("customer"), 18, INK, true));
        card.addView(text(order.optString("service"), 15, INK, false));
        String date = LocalDate.parse(order.optString("dueDate")).format(DISPLAY_DATE);
        card.addView(text("Entrega " + date + "  ·  " + STATUS_LABEL[statusIndex(order.optString("status"))], 14, MUTED, false));
        if ("pronto".equals(order.optString("status"))) {
            Button notify = button("Avisar pelo WhatsApp", true);
            notify.setOnClickListener(view -> notifyCustomer(order));
            card.addView(notify);
        }
        Button edit = button("Editar pedido " + order.optLong("id"), false);
        edit.setOnClickListener(view -> orderDialog(order));
        card.addView(edit);
        LinearLayout.LayoutParams spacing = new LinearLayout.LayoutParams(-1, -2);
        spacing.setMargins(0, dp(5), 0, dp(8));
        orderList.addView(card, spacing);
    }

    private static String phoneOf(JSONObject order) {
        return order.isNull("phone") ? "" : order.optString("phone");
    }

    private static String displayPhone(String phone) {
        if (!phone.matches("55\\d{10,11}")) return phone.isEmpty() ? "" : "+" + phone;
        int middle = phone.length() - 4;
        return "(" + phone.substring(2, 4) + ") " + phone.substring(4, middle) + "-" + phone.substring(middle);
    }

    // Abre a conversa com o texto pronto. Sem telefone, o WhatsApp pede para escolher o contato.
    private void notifyCustomer(JSONObject order) {
        StringBuilder name = new StringBuilder();
        for (String word : order.optString("customer").trim().split("\\s+")) {
            if (word.isEmpty()) continue;
            if (name.length() > 0) name.append(' ');
            name.append(word.substring(0, 1).toUpperCase(new Locale("pt", "BR"))).append(word.substring(1));
        }
        String message = "Oi, " + name + "! Seu pedido está pronto (" + order.optString("service") + ") e você já pode vir buscar.";
        Uri link = Uri.parse("https://wa.me/" + phoneOf(order)).buildUpon().appendQueryParameter("text", message).build();
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, link));
        } catch (ActivityNotFoundException exception) {
            feedback.setText("Não foi possível abrir o WhatsApp neste aparelho.");
        }
    }

    private void configure() {
        if (loading) return;
        LinearLayout fields = dialogFields();
        EditText url = field(fields, "Endereço da API", 250, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        url.setText(settings.getString("url", ""));
        EditText token = field(fields, "Código de acesso", 250, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        token.setText(settings.getString("token", ""));
        TextView error = text("", 14, ACCENT, false);
        fields.addView(error);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("Conexão com o ateliê")
                .setView(fields).setNegativeButton("Cancelar", null).setPositiveButton("Conectar", null).create();
        dialog.setOnShowListener(event -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            String address;
            try {
                address = OrderApi.normalizeUrl(url.getText().toString());
            } catch (IllegalArgumentException exception) {
                url.setError("Informe um endereço válido da API.");
                return;
            }
            String password = token.getText().toString().trim();
            if (password.length() < 24 || password.contains(" ")) {
                token.setError("Confira o código de acesso.");
                return;
            }
            setSaving(dialog, true);
            error.setText("Verificando conexão…");
            run(() -> new OrderApi(address, password).call("GET", "/v1/orders", null), result -> {
                settings.edit().putString("url", address).putString("token", password).apply();
                orderList.removeAllViews();
                nextBefore = null;
                dialog.dismiss();
                loadOrders(false);
            }, message -> {
                setSaving(dialog, false);
                error.setText(message);
            });
        }));
        dialog.show();
    }

    private void orderDialog(JSONObject order) {
        if (!connected()) return;
        boolean editing = order != null;
        LinearLayout fields = dialogFields();
        EditText customer = field(fields, "Cliente", 100, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS);
        EditText service = field(fields, "Peça ou serviço", 240, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        EditText phone = field(fields, "WhatsApp com DDD (opcional)", 40, InputType.TYPE_CLASS_PHONE);
        LocalDate[] delivery = { editing ? LocalDate.parse(order.optString("dueDate")) : LocalDate.now() };
        Button date = button("", false);
        Runnable dateLabel = () -> date.setText("Entrega: " + delivery[0].format(DISPLAY_DATE));
        dateLabel.run();
        date.setOnClickListener(view -> new DatePickerDialog(this, (picker, year, month, day) -> {
            delivery[0] = LocalDate.of(year, month + 1, day);
            dateLabel.run();
        }, delivery[0].getYear(), delivery[0].getMonthValue() - 1, delivery[0].getDayOfMonth()).show());
        fields.addView(date);

        Spinner status = new Spinner(this);
        if (editing) {
            customer.setText(order.optString("customer"));
            service.setText(order.optString("service"));
            phone.setText(displayPhone(phoneOf(order)));
            fields.addView(text("Status", 14, MUTED, true));
            ArrayAdapter<String> adapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, STATUS_LABEL);
            adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
            status.setAdapter(adapter);
            status.setSelection(statusIndex(order.optString("status")));
            fields.addView(status, new LinearLayout.LayoutParams(-1, dp(48)));
        }
        TextView error = text("", 14, ACCENT, false);
        fields.addView(error);
        String requestId = UUID.randomUUID().toString();
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle(editing ? "Editar pedido #" + order.optLong("id") : "Nova encomenda")
                .setView(scrollable(fields)).setNegativeButton("Cancelar", null).setPositiveButton("Salvar", null).create();
        dialog.setOnShowListener(event -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            String name = customer.getText().toString().trim();
            String work = service.getText().toString().trim();
            if (name.isEmpty()) { customer.setError("Informe o nome da cliente."); return; }
            if (work.isEmpty()) { service.setError("Informe a peça ou o serviço."); return; }
            String contact = phone.getText().toString().trim();
            int selected = status.getSelectedItemPosition();
            OrderApi client = api();
            LocalDate selectedDate = delivery[0];
            setSaving(dialog, true);
            error.setText("Salvando…");
            run(() -> {
                JSONObject body = new JSONObject().put("customer", name).put("service", work).put("dueDate", selectedDate.toString()).put("phone", contact);
                if (editing) {
                    return client.call("PATCH", "/v1/orders/" + order.optLong("id"), body.put("status", STATUS[selected]));
                }
                return client.call("POST", "/v1/orders", body.put("requestId", requestId));
            }, result -> {
                dialog.dismiss();
                Toast.makeText(this, "Pedido #" + result.optLong("id") + " salvo.", Toast.LENGTH_SHORT).show();
                loadOrders(false);
                boolean becameReady = editing && "pronto".equals(result.optString("status")) && !"pronto".equals(order.optString("status"));
                if (becameReady && !phoneOf(result).isEmpty()) notifyCustomer(result);
            }, message -> {
                setSaving(dialog, false);
                error.setText(message);
            });
        }));
        dialog.show();
    }

    private void setSaving(AlertDialog dialog, boolean saving) {
        dialog.setCancelable(!saving);
        dialog.setCanceledOnTouchOutside(false);
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(!saving);
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(!saving);
    }

    private interface Request { JSONObject execute() throws Exception; }
    private interface Result { void accept(JSONObject result); }
    private interface Failure { void accept(String error); }

    private void run(Request request, Result result, Failure failure) {
        executor.execute(() -> {
            try {
                JSONObject response = request.execute();
                runOnUiThread(() -> { if (!isDestroyed()) result.accept(response); });
            } catch (Exception exception) {
                String message = exception instanceof java.io.IOException && exception.getClass() == java.io.IOException.class
                        ? exception.getMessage() : "Não foi possível acessar a API. Confira a conexão e tente novamente.";
                runOnUiThread(() -> { if (!isDestroyed()) failure.accept(message); });
            }
        });
    }

    @Override protected void onDestroy() {
        executor.shutdownNow();
        super.onDestroy();
    }

    private int statusIndex(String value) {
        for (int index = 0; index < STATUS.length; index++) if (STATUS[index].equals(value)) return index;
        return 0;
    }

    private EditText field(LinearLayout root, String label, int limit, int inputType) {
        EditText input = new EditText(this);
        TextView caption = text(label, 14, MUTED, true);
        caption.setLabelFor(input.getId() == View.NO_ID ? View.generateViewId() : input.getId());
        input.setId(caption.getLabelFor());
        root.addView(caption);
        input.setInputType(inputType);
        input.setSingleLine(true);
        input.setFilters(new InputFilter[]{new InputFilter.LengthFilter(limit)});
        root.addView(input, new LinearLayout.LayoutParams(-1, -2));
        return input;
    }

    private ScrollView scrollable(View content) {
        ScrollView scroll = new ScrollView(this);
        scroll.addView(content);
        return scroll;
    }

    private LinearLayout dialogFields() {
        LinearLayout layout = column();
        layout.setPadding(dp(22), dp(12), dp(22), dp(4));
        return layout;
    }

    private LinearLayout column() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    private LinearLayout row() {
        LinearLayout layout = new LinearLayout(this);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        return layout;
    }

    private TextView text(String content, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(content);
        view.setTextSize(size);
        view.setTextColor(color);
        if (bold) view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return view;
    }

    private Button button(String label, boolean primary) {
        Button view = new Button(this);
        view.setText(label);
        view.setAllCaps(false);
        if (primary) {
            view.setTextColor(Color.WHITE);
            view.setBackgroundTintList(new android.content.res.ColorStateList(
                    new int[][]{new int[]{-android.R.attr.state_enabled}, new int[]{}}, new int[]{MUTED, ACCENT}));
        } else {
            view.setTextColor(ACCENT);
        }
        return view;
    }

    private GradientDrawable background(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }

    private int dp(int amount) { return Math.round(getResources().getDisplayMetrics().density * amount); }
}
