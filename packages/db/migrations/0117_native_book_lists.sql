CREATE TABLE book_lists (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 name text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT book_lists_name_length CHECK (char_length(btrim(name)) BETWEEN 1 AND 80)
);
--> statement-breakpoint
CREATE UNIQUE INDEX book_lists_user_name_unique ON book_lists(user_id, lower(name));
--> statement-breakpoint
CREATE TABLE book_list_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 list_id uuid NOT NULL REFERENCES book_lists(id) ON DELETE CASCADE,
 work_key text NOT NULL,
 snapshot jsonb NOT NULL,
 added_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT book_list_items_list_work_unique UNIQUE(list_id, work_key)
);
--> statement-breakpoint
ALTER TABLE book_requests
 ADD COLUMN list_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
 ADD COLUMN list_work_key text,
 ADD COLUMN list_format text,
 ADD COLUMN list_isbn13 text;
--> statement-breakpoint
ALTER TABLE book_requests DROP CONSTRAINT book_requests_origin_enum;
--> statement-breakpoint
ALTER TABLE book_requests ADD CONSTRAINT book_requests_origin_enum CHECK (origin IN ('goodreads','pairing','collection','list'));
--> statement-breakpoint
ALTER TABLE book_requests DROP CONSTRAINT book_requests_origin_keys;
--> statement-breakpoint
ALTER TABLE book_requests ADD CONSTRAINT book_requests_origin_keys CHECK (
 (origin = 'goodreads' AND shelf_item_id IS NOT NULL AND integration_id IS NOT NULL) OR
 (origin = 'pairing' AND pairing_books_item_id IS NOT NULL) OR
 (origin = 'collection' AND collection_id IS NOT NULL AND collection_member_ref IS NOT NULL) OR
 (origin = 'list' AND list_user_id IS NOT NULL AND list_work_key IS NOT NULL AND list_format IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE book_requests ADD CONSTRAINT book_requests_list_keys CHECK (
 (origin = 'list' AND integration_id IS NULL AND shelf_item_id IS NULL AND pairing_books_item_id IS NULL AND collection_id IS NULL AND collection_member_ref IS NULL AND comic_status IS NULL AND list_format IN ('ebook','audiobook') AND
 ((list_format = 'ebook' AND audio_status = 'landed') OR (list_format = 'audiobook' AND ebook_status = 'landed'))) OR
 (origin <> 'list' AND list_user_id IS NULL AND list_work_key IS NULL AND list_format IS NULL AND list_isbn13 IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX book_requests_list_work_format_unique ON book_requests(list_user_id, list_work_key, list_format) WHERE origin = 'list';
