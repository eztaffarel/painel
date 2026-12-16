# Painel encosta.aê

Painel de vendas para revendedores de placas NFC.

Os arquivos do site ficam na pasta `publico`:

- `index.html`: entrar, criar conta, recuperar senha
- `app.html`: o painel
- `config.js`: chaves públicas do Supabase, link da assinatura e WhatsApp de suporte
- `nuvem.js`: login, plano e dados (Supabase)
- `catalogo.js`: fotos do catálogo modelo

## Supabase

- `supabase/migrations`: estrutura do banco (já aplicada no projeto `painel-encosta`)
- `supabase/functions/kiwify`: recebe os webhooks da Kiwify e libera/bloqueia o painel pelo e-mail
  - URL: `https://bdwtmnikoykktuxsyxds.supabase.co/functions/v1/kiwify`
  - Segredos: `KIWIFY_TOKEN` (obrigatório) e `KIWIFY_PRODUTO_PAINEL` (id do produto do painel)
