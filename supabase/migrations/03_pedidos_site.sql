-- Pedidos feitos pela sacolinha do site (encostaae.com/plaquinhas)
create table public.pedidos_site (
  id bigint generated always as identity primary key,
  criado_em timestamptz not null default now(),
  nome text not null check (char_length(nome) between 2 and 120),
  whatsapp text not null check (char_length(whatsapp) between 8 and 30),
  email text check (email is null or char_length(email) <= 160),
  cidade text check (cidade is null or char_length(cidade) <= 200),
  negocio text check (negocio is null or char_length(negocio) <= 160),
  obs text check (obs is null or char_length(obs) <= 1000),
  itens jsonb not null check (jsonb_typeof(itens) = 'array' and jsonb_array_length(itens) between 1 and 60 and pg_column_size(itens) < 20000),
  total_estimado numeric(10,2) check (total_estimado is null or total_estimado between 0 and 1000000),
  status text not null default 'novo' check (status in ('novo','em contato','fechado','perdido'))
);
alter table public.pedidos_site enable row level security;
revoke all on public.pedidos_site from anon, authenticated;
grant insert (nome, whatsapp, email, cidade, negocio, obs, itens, total_estimado) on public.pedidos_site to anon, authenticated;
grant select, delete on public.pedidos_site to authenticated;
grant update (status) on public.pedidos_site to authenticated;
create policy "site envia pedido" on public.pedidos_site for insert to anon, authenticated with check (status = 'novo');
create policy "admin le pedidos" on public.pedidos_site for select to authenticated using (exists (select 1 from public.perfis p where p.id = auth.uid() and p.is_admin));
create policy "admin muda status" on public.pedidos_site for update to authenticated using (exists (select 1 from public.perfis p where p.id = auth.uid() and p.is_admin)) with check (true);
create policy "admin apaga" on public.pedidos_site for delete to authenticated using (exists (select 1 from public.perfis p where p.id = auth.uid() and p.is_admin));
create index on public.pedidos_site (criado_em desc);
