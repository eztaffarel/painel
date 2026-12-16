-- =====================================================================
-- Painel encosta.aê — estrutura do banco (rodar UMA vez no SQL Editor)
-- =====================================================================

-- 1) Perfil de cada revendedor (criado automaticamente no cadastro)
create table if not exists public.perfis (
  id          uuid primary key references auth.users on delete cascade,
  nome        text,
  empresa     text,
  whatsapp    text,
  email       text,
  status      text not null default 'teste' check (status in ('teste','ativo','bloqueado')),
  teste_ate   timestamptz not null default (now() + interval '7 days'),
  ativo_ate   timestamptz,           -- vazio = ativo sem data de fim
  is_admin    boolean not null default false,
  criado_em   timestamptz not null default now()
);

alter table public.perfis enable row level security;

-- O usuário vê o próprio perfil e só pode mudar nome, empresa e WhatsApp.
-- Status, datas e admin só mudam pelo painel do Supabase (ou pela cobrança automática, depois).
drop policy if exists "ver proprio perfil" on public.perfis;
create policy "ver proprio perfil" on public.perfis
  for select using (auth.uid() = id);

drop policy if exists "editar proprio perfil" on public.perfis;
create policy "editar proprio perfil" on public.perfis
  for update using (auth.uid() = id) with check (auth.uid() = id);

revoke insert, update, delete on public.perfis from anon, authenticated;
grant select on public.perfis to authenticated;
grant update (nome, empresa, whatsapp) on public.perfis to authenticated;

-- Cria o perfil quando alguém se cadastra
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
  return new;
end $$;

drop trigger if exists ao_cadastrar on auth.users;
create trigger ao_cadastrar
  after insert on auth.users
  for each row execute function public.criar_perfil();

-- Diz se o usuário logado pode usar o painel agora
create or replace function public.tem_acesso()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.perfis p
    where p.id = auth.uid()
      and (
        p.is_admin
        or (p.status = 'ativo' and (p.ativo_ate is null or p.ativo_ate > now()))
        or (p.status = 'teste' and p.teste_ate > now())
      )
  );
$$;
grant execute on function public.tem_acesso() to authenticated;

-- 2) Dados do painel (clientes, vendas, agenda, despesas, produtos, estoque...)
--    Cada linha pertence a um usuário; ninguém enxerga os dados de outro.
create table if not exists public.registros (
  user_id        uuid not null default auth.uid() references auth.users on delete cascade,
  colecao        text not null,
  id             text not null,
  dados          jsonb not null default '{}'::jsonb,
  atualizado_em  timestamptz not null default now(),
  primary key (user_id, colecao, id),
  constraint registro_tamanho check (pg_column_size(dados) < 200000),
  constraint colecao_valida check (colecao in ('clients','sales','expenses','events','products','stock','settings'))
);

alter table public.registros enable row level security;

-- Ler: sempre os próprios dados (mesmo com acesso vencido, nada se perde)
drop policy if exists "ler proprios dados" on public.registros;
create policy "ler proprios dados" on public.registros
  for select using (user_id = auth.uid());

-- Gravar/apagar: só os próprios dados e com acesso em dia
drop policy if exists "criar proprios dados" on public.registros;
create policy "criar proprios dados" on public.registros
  for insert with check (user_id = auth.uid() and public.tem_acesso());

drop policy if exists "editar proprios dados" on public.registros;
create policy "editar proprios dados" on public.registros
  for update using (user_id = auth.uid() and public.tem_acesso())
  with check (user_id = auth.uid() and public.tem_acesso());

drop policy if exists "apagar proprios dados" on public.registros;
create policy "apagar proprios dados" on public.registros
  for delete using (user_id = auth.uid() and public.tem_acesso());

grant select, insert, update, delete on public.registros to authenticated;
revoke all on public.registros from anon;

-- Atualiza a data de modificação a cada gravação
create or replace function public.marcar_atualizacao()
returns trigger language plpgsql as $$
begin new.atualizado_em := now(); return new; end $$;

drop trigger if exists registros_atualizado on public.registros;
create trigger registros_atualizado
  before update on public.registros
  for each row execute function public.marcar_atualizacao();
