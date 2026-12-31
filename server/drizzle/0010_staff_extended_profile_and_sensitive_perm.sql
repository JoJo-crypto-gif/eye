ALTER TABLE "staff" ADD COLUMN "middle_name" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "employment_type" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "manager_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "probation_end_date" date;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "emergency_contact_name" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "emergency_contact_relationship" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "emergency_contact_phone" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "date_of_birth" date;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "gender" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "residential_address" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "personal_email" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "national_id_number" text;--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_manager_staff_id_staff_id_fk" FOREIGN KEY ("manager_staff_id") REFERENCES "public"."staff"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "staff_manager_staff_id_idx" ON "staff" USING btree ("manager_staff_id");--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_employment_type_chk" CHECK ("staff"."employment_type" IS NULL OR "staff"."employment_type" IN ('full_time', 'part_time', 'contract', 'locum', 'intern'));--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_gender_chk" CHECK ("staff"."gender" IS NULL OR "staff"."gender" IN ('female', 'male', 'other', 'prefer_not_to_say'));--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_not_own_manager_chk" CHECK ("staff"."manager_staff_id" IS NULL OR "staff"."manager_staff_id" <> "staff"."id");--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_probation_after_hire_chk" CHECK ("staff"."hire_date" IS NULL OR "staff"."probation_end_date" IS NULL OR "staff"."probation_end_date" >= "staff"."hire_date");--> statement-breakpoint
-- Seed the new `hr.staff.sensitive.read` permission onto Admin and HR Manager roles idempotently.
-- Safe on both fresh and existing databases; Branch Manager and Staff Member keep it off by default
-- so the clinic can decide per role in Role Management.
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", 'hr.staff.sensitive.read'
FROM "roles" r
WHERE r."slug" IN ('admin', 'hr')
ON CONFLICT ("role_id", "permission") DO NOTHING;
