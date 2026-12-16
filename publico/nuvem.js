/* Painel encosta.aê — conexão com o Supabase (login, plano e dados) */
(function(){
"use strict";
const C=window.PAINEL_CONFIG;
const sb=window.supabase.createClient(C.supabaseUrl,C.supabaseKey);
const TABELA="registros";
const base=location.href.replace(/[#?].*$/,"").replace(/[^/]*$/,"");
const DIA=864e5;

const esc=s=>String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const zap=t=>"https://wa.me/55"+C.whatsappSuporte+"?text="+encodeURIComponent(t);

function erro(e){
  const x=new Error((e&&e.message)||"erro");
  const c=e&&e.code;
  x.code=c==="42501"?"sem_acesso":c==="23514"?"tamanho":"falha";
  return x;
}

/* ---------- banco local espelhado no Supabase, com a mesma "cara" do armazenamento antigo ---------- */
function criarDb(userId){
  const cache={};               // colecao -> Map(id -> dados)
  const ouvColecao={};          // colecao -> [fn]
  const ouvDoc={};              // "colecao/id" -> [fn]
  const mapa=col=>cache[col]||(cache[col]=new Map());
  const snapCol=col=>({docs:[...mapa(col)].map(([id,d])=>({id,data:()=>d}))});
  const snapDoc=(col,id)=>{const m=mapa(col);return{exists:m.has(id),data:()=>m.get(id)}};
  function avisar(col,id){
    (ouvColecao[col]||[]).forEach(fn=>{try{fn(snapCol(col))}catch(e){console.error(e)}});
    if(id!=null)(ouvDoc[col+"/"+id]||[]).forEach(fn=>{try{fn(snapDoc(col,id))}catch(e){console.error(e)}});
  }
  async function carregar(){
    const novo={};let de=0;const passo=1000;
    for(;;){
      const {data,error}=await sb.from(TABELA).select("colecao,id,dados").order("colecao").order("id").range(de,de+passo-1);
      if(error)throw erro(error);
      data.forEach(r=>{(novo[r.colecao]||(novo[r.colecao]=new Map())).set(r.id,r.dados)});
      if(data.length<passo)break;de+=passo;
    }
    Object.keys(cache).forEach(k=>{if(!novo[k])cache[k]=new Map()});
    Object.assign(cache,novo);
  }
  function avisarTudo(){
    Object.keys(ouvColecao).forEach(col=>avisar(col,null));
    Object.keys(ouvDoc).forEach(k=>{const [col,id]=k.split("/");(ouvDoc[k]||[]).forEach(fn=>fn(snapDoc(col,id)))});
  }
  const db={
    doc(path){
      const i=path.indexOf("/");const col=path.slice(0,i),id=path.slice(i+1);
      return{
        async set(obj){
          const dados=JSON.parse(JSON.stringify(obj));
          const {error}=await sb.from(TABELA).upsert({user_id:userId,colecao:col,id,dados},{onConflict:"user_id,colecao,id"});
          if(error)throw erro(error);
          mapa(col).set(id,dados);avisar(col,id);
        },
        async delete(){
          const {error}=await sb.from(TABELA).delete().eq("user_id",userId).eq("colecao",col).eq("id",id);
          if(error)throw erro(error);
          mapa(col).delete(id);avisar(col,id);
        },
        onSnapshot(fn){(ouvDoc[col+"/"+id]||(ouvDoc[col+"/"+id]=[])).push(fn);fn(snapDoc(col,id));return()=>{}}
      };
    },
    collection(col){
      return{onSnapshot(fn){(ouvColecao[col]||(ouvColecao[col]=[])).push(fn);fn(snapCol(col));return()=>{}}};
    }
  };
  return{db,carregar,avisarTudo};
}

/* ---------- plano / acesso ---------- */
function situacao(p){
  const agora=Date.now();
  if(p.is_admin)return{ok:true,tipo:"admin"};
  if(p.status==="ativo"&&(!p.ativo_ate||new Date(p.ativo_ate).getTime()>agora))return{ok:true,tipo:"ativo"};
  if(p.status==="teste"){const fim=new Date(p.teste_ate).getTime();if(fim>agora)return{ok:true,tipo:"teste",dias:Math.max(1,Math.ceil((fim-agora)/DIA))};return{ok:false,tipo:"teste_fim"}}
  if(p.status==="bloqueado")return{ok:false,tipo:"bloqueado"};
  return{ok:false,tipo:"vencido"};
}
let perfilAtual=null,sitAtual=null;

function faixaPlano(){
  const el=document.getElementById("plano");if(!el||!sitAtual)return;
  const s=sitAtual;
  const estilo='style="margin:0 0 10px;display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap"';
  if(s.tipo==="teste")el.innerHTML=`<div class="banner" ${estilo}><span><b>Teste grátis:</b> ${s.dias===1?"último dia":"faltam "+s.dias+" dias"}. Assine para não perder o acesso.</span><button class="btn sm pri" data-act="assinar">Assinar · ${esc(C.precoTexto)}</button></div>`;
  else if(!s.ok)el.innerHTML=`<div class="banner" ${estilo}><span><b>${s.tipo==="bloqueado"?"Acesso pausado.":s.tipo==="teste_fim"?"Seu teste grátis terminou.":"Sua assinatura venceu."}</b> Seus dados estão guardados. Assine para voltar a cadastrar e editar.</span><button class="btn sm pri" data-act="assinar">Assinar · ${esc(C.precoTexto)}</button></div>`;
  else if(s.tipo==="admin"){
    el.innerHTML=`<div class="banner" ${estilo}><span><b>Pedidos do site</b> <span id="novosPed"></span></span><a class="btn sm pri" href="pedidos.html">Ver pedidos</a></div>`;
    sb.from("pedidos_site").select("id",{count:"exact",head:true}).eq("status","novo").then(({count})=>{const n=document.getElementById("novosPed");if(n)n.textContent=count?`· ${count} novo${count===1?"":"s"} esperando resposta`:"· nenhum novo"});
  }
  else el.innerHTML="";
}

const Nuvem={
  async iniciar(){
    const view=document.getElementById("view");
    const {data:{session}}=await sb.auth.getSession();
    if(!session){location.replace(base+"index.html");return null}
    const user=session.user;

    let perfil=null;
    for(let t=0;t<3&&!perfil;t++){
      const {data}=await sb.from("perfis").select("*").eq("id",user.id).maybeSingle();
      perfil=data;if(!perfil)await new Promise(r=>setTimeout(r,800));
    }
    if(!perfil){
      view.innerHTML=`<div class="empty"><b>Não encontramos o seu cadastro</b>Saia e entre de novo. Se continuar, fale com o suporte no WhatsApp.</div>`;
      return null;
    }
    perfilAtual=perfil;sitAtual=situacao(perfil);faixaPlano();

    const loja=criarDb(user.id);
    try{await loja.carregar()}
    catch(e){view.innerHTML=`<div class="empty"><b>Não foi possível carregar seus dados</b>Confira a internet e recarregue a página.</div>`;return null}

    // Ao voltar para a aba depois de um tempo, busca de novo (para quem usa no celular e no computador)
    let ultima=Date.now();
    document.addEventListener("visibilitychange",async()=>{
      if(document.visibilityState!=="visible"||Date.now()-ultima<60e3)return;
      ultima=Date.now();
      try{await loja.carregar();loja.avisarTudo()}catch(_){}
    });
    sb.auth.onAuthStateChange(ev=>{if(ev==="SIGNED_OUT")location.replace(base+"index.html")});

    return{db:loja.db,perfil,podeEditar:sitAtual.ok};
  },
  async sair(){await sb.auth.signOut();location.replace(base+"index.html")},
  assinar(){
    if(C.linkAssinatura){
      const u=new URL(C.linkAssinatura);
      if(perfilAtual&&perfilAtual.email)u.searchParams.set("email",perfilAtual.email);
      window.open(u.toString(),"_blank","noopener");
    }else{
      window.open(zap("Oi! Quero assinar o Painel encosta.aê. Meu e-mail de cadastro: "+((perfilAtual&&perfilAtual.email)||"")),"_blank","noopener");
    }
  },
  semAcesso(){
    let el=document.getElementById("semacesso");
    if(!el){el=document.createElement("div");el.id="semacesso";document.body.appendChild(el)}
    el.innerHTML=`<div class="mback" style="position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:90" data-fechar></div>
      <div role="dialog" aria-modal="true" aria-labelledby="sa_t" style="position:fixed;z-index:91;left:50%;top:50%;transform:translate(-50%,-50%);width:min(92vw,400px);background:var(--surface);color:var(--ink);border:1px solid var(--line);border-radius:18px;padding:20px">
        <h2 id="sa_t" style="margin:0 0 6px">Assine para continuar editando</h2>
        <p style="color:var(--muted);margin:0 0 16px">Seus clientes, vendas e agenda estão guardados. Com a assinatura (${esc(C.precoTexto)}) você volta a cadastrar e editar na hora.</p>
        <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button class="btn" data-fechar>Agora não</button><button class="btn pri" data-act="assinar">Assinar</button></div>
      </div>`;
    el.querySelectorAll("[data-fechar]").forEach(b=>b.addEventListener("click",()=>el.innerHTML=""));
    el.querySelector("[data-act=assinar]").addEventListener("click",()=>el.innerHTML="");
  }
};
window.Nuvem=Nuvem;
})();
