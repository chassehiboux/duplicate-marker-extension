create table public.extension_global_settings (
    key text primary key check (key in ('departments', 'season', 'spring', 'newYear')),
    value jsonb not null default '{}' check (jsonb_typeof(value) = 'object'),
    revision integer not null default 0
);

create table public.extension_global_settings_editor (
    singleton boolean primary key default true check (singleton),
    user_id uuid not null references auth.users(id) on delete cascade
);

alter table public.extension_global_settings enable row level security;
alter table public.extension_global_settings_editor enable row level security;
revoke all on public.extension_global_settings, public.extension_global_settings_editor from anon, authenticated;
grant select on public.extension_global_settings to anon, authenticated;
grant select (singleton) on public.extension_global_settings_editor to authenticated;
grant update (value) on public.extension_global_settings to authenticated;

create policy "Read own editor assignment" on public.extension_global_settings_editor
    for select to authenticated using (user_id = (select auth.uid()));
create policy "Read published settings" on public.extension_global_settings
    for select to anon, authenticated using (true);
create policy "Publish settings as editor" on public.extension_global_settings
    for update to authenticated
    using (exists (select singleton from public.extension_global_settings_editor))
    with check (exists (select singleton from public.extension_global_settings_editor));

create function public.extension_bump_global_settings_revision()
returns trigger language plpgsql set search_path = ''
as $$
begin
    new.revision := old.revision + 1;
    return new;
end;
$$;

create trigger extension_global_settings_revision
    before update on public.extension_global_settings
    for each row execute function public.extension_bump_global_settings_revision();

revoke execute on function public.extension_bump_global_settings_revision() from public, anon, authenticated;

insert into public.extension_global_settings(key, value) values
    ('departments', '{}'),
    ('season', '{"active":"off","showSwitch":true,"showSettings":true}'),
    ('spring', '{}'),
    ('newYear', '{}');
