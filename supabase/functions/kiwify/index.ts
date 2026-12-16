// Painel encosta.aê — recebe os avisos (webhooks) da Kiwify e libera ou bloqueia o painel pelo e-mail.
//
// Segredos (Supabase > Edge Functions > Secrets):
//   KIWIFY_TOKEN            token do webhook criado na Kiwify (obrigatório)
//   KIWIFY_PRODUTO_PAINEL   id ou nome exato do produto do painel na Kiwify (opcional;
//                           vazio = aceita produtos com "painel" no nome)
import { createClient } from "npm:@supabase/supabase-js@2";

const DIA = 864e5;
const FOLGA_DIAS = 3; // dias extras depois do vencimento, para o cartão tentar de novo

const LIBERA = new Set(["order_approved", "compra_aprovada", "subscription_renewed", "approved"]);
const BLOQUEIA = new Set(["order_refunded", "compra_reembolsada", "refunded", "chargeback", "chargedback"]);
const DIAS_POR_PLANO = { weekly: 7, monthly: 30, bimonthly: 60, quarterly: 90, semiannual: 180, semiannually: 180, yearly: 365, annually: 365, annual: 365 };

async function hmacSha1Hex(chave, texto) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(chave), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const s = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(texto)));
  return [...s].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function iguais(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function data(v) {
  if (!v) return null;
  const d = new Date(String(v).replace(" ", "T"));
  return isNaN(d.getTime()) ? null : d;
}

export function extrair(b) {
  const c = b.Customer || b.customer || {};
  const p = b.Product || b.product || {};
  const s = b.Subscription || b.subscription || {};
  const futuras = (s.charges && s.charges.future) || [];
  return {
    evento: String(b.webhook_event_type || b.trigger || "").toLowerCase(),
    statusPedido: String(b.order_status || "").toLowerCase(),
    email: String(c.email || b.email || "").trim().toLowerCase(),
    produtoId: String(p.product_id || b.product_id || ""),
    produtoNome: String(p.product_name || b.product_name || ""),
    pedido: String(b.order_id || ""),
    assinaturaId: String(b.subscription_id || s.id || ""),
    proxCobranca: data(s.next_payment) || data(futuras[0] && futuras[0].charge_date),
    plano: String((s.plan && s.plan.frequency) || "").toLowerCase(),
  };
}

export function decidir(i) {
  if (BLOQUEIA.has(i.evento) || BLOQUEIA.has(i.statusPedido)) return "bloquear";
  if (LIBERA.has(i.evento)) return "liberar";
  if (!i.evento && i.statusPedido === "paid") return "liberar";
  return "ignorar"; // cancelada/atrasada: o acesso acaba sozinho quando vencer o período pago
}

export function produtoDoPainel(i, configurado) {
  const alvo = (configurado || "").trim().toLowerCase();
  if (alvo) return i.produtoId.toLowerCase() === alvo || i.produtoNome.trim().toLowerCase() === alvo;
  return i.produtoNome.toLowerCase().includes("painel");
}

export function novaValidade(i, atual, agora = new Date()) {
  let fim;
  if (i.proxCobranca && i.proxCobranca.getTime() > agora.getTime()) fim = i.proxCobranca.getTime();
  else fim = agora.getTime() + (DIAS_POR_PLANO[i.plano] || 31) * DIA;
  fim += FOLGA_DIAS * DIA;
  const antes = atual ? new Date(atual).getTime() : 0;
  return new Date(Math.max(fim, antes)).toISOString(); // nunca encurta um acesso já pago
}

export async function processar(raw, url, env, db) {
  const assinatura = (new URL(url).searchParams.get("signature") || "").toLowerCase();
  const valida = !!env.KIWIFY_TOKEN && !!assinatura && iguais(await hmacSha1Hex(env.KIWIFY_TOKEN, raw), assinatura);

  let corpo;
  try { corpo = JSON.parse(raw); } catch { return { status: 400, resultado: "corpo inválido" }; }
  const i = extrair(corpo);
  const registrar = (resultado) =>
    db.from("kiwify_eventos").insert({
      evento: i.evento || i.statusPedido, email: i.email, produto: i.produtoNome || i.produtoId,
      pedido: i.pedido, assinatura_valida: valida, resultado,
    });

  if (!valida) { await registrar("recusado: assinatura inválida (confira o KIWIFY_TOKEN)"); return { status: 401, resultado: "assinatura inválida" }; }
  if (!i.email) { await registrar("ignorado: sem e-mail"); return { status: 200, resultado: "sem e-mail" }; }
  if (!produtoDoPainel(i, env.KIWIFY_PRODUTO_PAINEL)) { await registrar("ignorado: outro produto"); return { status: 200, resultado: "outro produto" }; }

  const acao = decidir(i);
  if (acao === "ignorar") { await registrar("sem mudança (" + (i.evento || i.statusPedido || "?") + ")"); return { status: 200, resultado: "ignorado" }; }

  const { data: atual } = await db.from("assinaturas_kiwify").select("ativo_ate").eq("email", i.email).maybeSingle();
  const linha = {
    email: i.email,
    status: acao === "liberar" ? "ativo" : "bloqueado",
    ativo_ate: acao === "liberar" ? novaValidade(i, atual && atual.ativo_ate) : new Date().toISOString(),
    assinatura_id: i.assinaturaId || null,
    ultimo_evento: i.evento || i.statusPedido,
    atualizado_em: new Date().toISOString(),
  };
  const up = await db.from("assinaturas_kiwify").upsert(linha, { onConflict: "email" });
  if (up.error) { await registrar("erro ao salvar: " + up.error.message); return { status: 500, resultado: "erro" }; }
  const ap = await db.rpc("aplicar_assinatura", { p_email: i.email });
  if (ap.error) { await registrar("erro ao aplicar: " + ap.error.message); return { status: 500, resultado: "erro" }; }

  await registrar(acao === "liberar" ? "liberado até " + linha.ativo_ate.slice(0, 10) : "bloqueado");
  return { status: 200, resultado: acao };
}

if (typeof Deno !== "undefined") {
  const env = { KIWIFY_TOKEN: Deno.env.get("KIWIFY_TOKEN") || "", KIWIFY_PRODUTO_PAINEL: Deno.env.get("KIWIFY_PRODUTO_PAINEL") || "" };
  const db = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  Deno.serve(async (req) => {
    if (req.method !== "POST") return new Response("Painel encosta.aê: webhook da Kiwify ativo", { status: 200 });
    try {
      const r = await processar(await req.text(), req.url, env, db);
      return new Response(JSON.stringify(r), { status: r.status, headers: { "content-type": "application/json" } });
    } catch (e) {
      console.error(e);
      return new Response(JSON.stringify({ resultado: "erro" }), { status: 500, headers: { "content-type": "application/json" } });
    }
  });
}
