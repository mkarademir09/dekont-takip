-- Dekont Takip Pro v2.0 - Cloudflare D1 Schema
CREATE TABLE IF NOT EXISTS schools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT '',
  submission_open INTEGER NOT NULL DEFAULT 1,
  active_month TEXT NOT NULL DEFAULT '',
  auto_approve_enabled INTEGER NOT NULL DEFAULT 0,
  pay_day_start INTEGER NOT NULL DEFAULT 1,
  pay_day_end INTEGER NOT NULL DEFAULT 8,
  drive_connected INTEGER NOT NULL DEFAULT 0,
  drive_email TEXT NOT NULL DEFAULT '',
  drive_refresh_token TEXT NOT NULL DEFAULT '',
  drive_access_token TEXT NOT NULL DEFAULT '',
  drive_token_expiry TEXT,
  drive_root_folder_id TEXT NOT NULL DEFAULT '',
  drive_pending_folder_id TEXT NOT NULL DEFAULT '',
  drive_approved_folder_id TEXT NOT NULL DEFAULT '',
  drive_missing_folder_id TEXT NOT NULL DEFAULT '',
  drive_rejected_folder_id TEXT NOT NULL DEFAULT '',
  whatsapp_template TEXT NOT NULL DEFAULT 'Sayın ilgili, {ogrenci} ({isletme}) öğrencimizin {ay} ayı ({ucret} TL) dekontu hakkında bilgilendirme: {not}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  related_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(school_id, username)
);

CREATE TABLE IF NOT EXISTS periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  year INTEGER NOT NULL DEFAULT 2026,
  month_num INTEGER NOT NULL DEFAULT 12,
  month_label TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  is_archived INTEGER NOT NULL DEFAULT 0,
  late_collection_mode INTEGER NOT NULL DEFAULT 0,
  drive_folder_id TEXT NOT NULL DEFAULT '',
  drive_pending_folder_id TEXT NOT NULL DEFAULT '',
  drive_approved_folder_id TEXT NOT NULL DEFAULT '',
  drive_missing_folder_id TEXT NOT NULL DEFAULT '',
  drive_rejected_folder_id TEXT NOT NULL DEFAULT '',
  drive_sources_folder_id TEXT NOT NULL DEFAULT '',
  drive_sheet_file_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS receipt_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  period_id INTEGER REFERENCES periods(id) ON DELETE SET NULL,
  business_name TEXT NOT NULL,
  student_name TEXT NOT NULL,
  month TEXT NOT NULL,
  expected_amount REAL NOT NULL DEFAULT 0,
  teacher_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'BEKLIYOR',
  admin_note TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL DEFAULT '',
  business_phone TEXT NOT NULL DEFAULT '',
  teacher_phone TEXT NOT NULL DEFAULT '',
  parent_approval_missing INTEGER NOT NULL DEFAULT 0,
  business_approval_missing INTEGER NOT NULL DEFAULT 0,
  is_approval_only INTEGER NOT NULL DEFAULT 0,
  is_late_upload INTEGER NOT NULL DEFAULT 0,
  reviewed_by TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS receipt_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  record_id INTEGER NOT NULL REFERENCES receipt_records(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  storage_backend TEXT NOT NULL DEFAULT 'gdrive',
  drive_file_id TEXT NOT NULL DEFAULT '',
  drive_web_link TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT 'application/pdf',
  file_size INTEGER NOT NULL DEFAULT 0,
  file_status TEXT NOT NULL DEFAULT 'ACTIVE',
  reject_reason TEXT NOT NULL DEFAULT '',
  uploaded_by_name TEXT NOT NULL DEFAULT '',
  uploaded_by_role TEXT NOT NULL DEFAULT '',
  detected_amount REAL,
  amount_match TEXT NOT NULL DEFAULT 'UNKNOWN',
  extracted_summary TEXT NOT NULL DEFAULT '',
  verification_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  record_id INTEGER REFERENCES receipt_records(id) ON DELETE CASCADE,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS ix_records_school_status ON receipt_records(school_id, status);
CREATE INDEX IF NOT EXISTS ix_records_school_teacher ON receipt_records(school_id, teacher_name);
CREATE INDEX IF NOT EXISTS ix_records_school_business ON receipt_records(school_id, business_name);
CREATE INDEX IF NOT EXISTS ix_files_record ON receipt_files(record_id);
CREATE INDEX IF NOT EXISTS ix_logs_school ON audit_logs(school_id, created_at);
