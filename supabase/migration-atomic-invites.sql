-- Register a new member and consume a valid invitation in one transaction.
create or replace function public.crm_join_by_invite(p_code text,p_tg_id bigint,p_name text,p_username text)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare inv public.crm_settings; member public.members; inserted boolean := false; used integer; max_uses integer;
begin
  if p_code !~ '^[A-Fa-f0-9]{8}$' or p_tg_id is null or p_tg_id<=0 then return null; end if;
  select * into member from public.members where tg_id=p_tg_id;
  if found then return jsonb_build_object('member',to_jsonb(member),'joined',false); end if;
  select * into inv from public.crm_settings where key='invite:'||upper(p_code) for update;
  if not found or coalesce((inv.value->>'active')::boolean,false)=false then return null; end if;
  used:=coalesce((inv.value->>'uses')::integer,0); max_uses:=coalesce((inv.value->>'max_uses')::integer,1);
  if used<0 or max_uses<1 or used>=max_uses then return null; end if;
  insert into public.members(tg_id,name,username,role,share) values(p_tg_id,left(coalesce(p_name,''),200),left(coalesce(p_username,''),100),'member',0)
    on conflict(tg_id) do nothing returning * into member;
  inserted:=found;
  if inserted then
    update public.crm_settings set value=jsonb_set(value,'{uses}',to_jsonb(used+1),true) where key=inv.key;
  else
    select * into member from public.members where tg_id=p_tg_id;
  end if;
  return jsonb_build_object('member',to_jsonb(member),'joined',inserted,'code',upper(p_code),'left',greatest(max_uses-used-1,0));
end $$;
revoke all on function public.crm_join_by_invite(text,bigint,text,text) from public,anon,authenticated;
grant execute on function public.crm_join_by_invite(text,bigint,text,text) to service_role;
