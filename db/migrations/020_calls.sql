create table if not exists prospects (
  id             uuid primary key default gen_random_uuid(),
  nom_entreprise text,
  siret          text,
  telephone      text,
  secteur        text,
  ca_estime      integer,
  anciennete_ans integer,
  locam_eligible boolean,
  created_at     timestamptz not null default now()
);

create table if not exists calls (
  id                       uuid primary key default gen_random_uuid(),
  prospect_id              uuid references prospects(id),
  status                   text not null default 'PENDING',
  consent_obtained         boolean not null default true,
  audio_url                text,
  audio_duration_sec       real,
  recorded_at              timestamptz,
  transcript_raw           text,
  transcript_diarized      jsonb,
  utterances               jsonb,
  commercial_speaker_label integer,
  diarisation_fiable       boolean,
  metrics                  jsonb,
  analysis                 jsonb,
  feedback_whatsapp        text,
  analyse_partielle        boolean default false,
  error_step               text,
  error_message            text,
  whatsapp_message_id      text unique,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz default now()
);

create index if not exists idx_calls_status on calls(status);
create index if not exists idx_calls_prospect on calls(prospect_id);
