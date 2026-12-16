-- =====================================================================
-- Painel encosta.aê — assinaturas pela Kiwify
-- =====================================================================

-- Situação da assinatura de cada e-mail que comprou na Kiwify.
-- Fica separada dos perfis porque o aluno pode pagar antes de criar a conta no painel.
create table if not exists public.assinaturas_kiwify (
  email          text primary key check (email = lower(email)),
  status         text not null check (status in ('ativo','bloqueado')),
  ativo_ate      timestamptz,
  assinatura_id  text,
  ultimo_evento  text,
  atualizado_em  timestamptz not null default now()
);
alter table public.assinaturas_kiwify enable row level security;
revoke all on public.assinaturas_kiwify from anon, authenticated;

-- Registro de tudo que a Kiwify mandou (para conferir se algo der errado)
create table if not exists public.kiwify_eventos (
  id                bigserial primary key,
  recebido_em       timestamptz not null default now(),
  evento            text,
  email             text,
  produto           text,
  pedido            text,
  assinatura_valida boolean,
  resultado         text
);
alter table public.kiwify_eventos enable row level security;
revoke all on public.kiwify_eventos from anon, authenticated;

-- Copia a situação da assinatura para o perfil do painel com o mesmo e-mail (admin nunca é mexido)
create or replace function public.aplicar_assinatura(p_email text)
returns void language sql security definer set search_path = public as $$
  update public.perfis p
     set status = a.status,
         ativo_ate = a.ativo_ate
    from public.assinaturas_kiwify a
   where a.email = lower(p_email)
     and lower(p.email) = a.email
     and not p.is_admin;
$$;
revoke execute on function public.aplicar_assinatura(text) from public, anon, authenticated;
grant execute on function public.aplicar_assinatura(text) to service_role;

-- Quem pagou antes de criar a conta já entra liberado
create or replace function public.criar_perfil()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.perfis (id, nome, empresa, whatsapp, email)
  values (
    new.id,
    new.raw_user_meta_data->>'nome',
    new.raw_user_meta_data->>'empresa',
    new.raw_user_meta_data->>'whatsapp',
    new.email
  )
  on conflict (id) do nothing;
  perform public.aplicar_assinatura(new.email);
  return new;
end $$;
