-- Data-only migration: map the former job-specific category and stage values onto the generic defaults.
-- Values are plain strings, so no schema change is needed.

UPDATE "Email" SET "category" = CASE "category"
  WHEN 'applied' THEN 'important'
  WHEN 'assessment' THEN 'action_needed'
  WHEN 'interview_scheduled' THEN 'meeting'
  WHEN 'interview_positive' THEN 'update'
  WHEN 'offer' THEN 'receipt'
  WHEN 'rejection' THEN 'spam'
  WHEN 'recruiter_outreach' THEN 'social'
  WHEN 'placement_cell' THEN 'newsletter'
  WHEN 'job_alert' THEN 'promotion'
  ELSE "category" END
WHERE "category" IN ('applied', 'assessment', 'interview_scheduled', 'interview_positive', 'offer', 'rejection', 'recruiter_outreach', 'placement_cell', 'job_alert');

UPDATE "Application" SET "stage" = CASE "stage"
  WHEN 'applied' THEN 'new'
  WHEN 'positive' THEN 'in_progress'
  WHEN 'assessment' THEN 'action'
  WHEN 'interview' THEN 'scheduled'
  WHEN 'offer' THEN 'done'
  WHEN 'rejected' THEN 'dismissed'
  ELSE "stage" END
WHERE "stage" IN ('applied', 'positive', 'assessment', 'interview', 'offer', 'rejected');

-- System category tags are the kebab-case category name; rename them unless the target name already exists.
UPDATE "Tag" SET "name" = 'important' WHERE "system" = 1 AND "name" = 'applied' AND NOT EXISTS (SELECT 1 FROM "Tag" t WHERE t."name" = 'important');
UPDATE "Tag" SET "name" = 'action-needed' WHERE "system" = 1 AND "name" = 'assessment' AND NOT EXISTS (SELECT 1 FROM "Tag" t WHERE t."name" = 'action-needed');
UPDATE "Tag" SET "name" = 'meeting' WHERE "system" = 1 AND "name" = 'interview-scheduled' AND NOT EXISTS (SELECT 1 FROM "Tag" t WHERE t."name" = 'meeting');
UPDATE "Tag" SET "name" = 'update' WHERE "system" = 1 AND "name" = 'interview-positive' AND NOT EXISTS (SELECT 1 FROM "Tag" t WHERE t."name" = 'update');
UPDATE "Tag" SET "name" = 'receipt' WHERE "system" = 1 AND "name" = 'offer' AND NOT EXISTS (SELECT 1 FROM "Tag" t WHERE t."name" = 'receipt');
UPDATE "Tag" SET "name" = 'spam' WHERE "system" = 1 AND "name" = 'rejection' AND NOT EXISTS (SELECT 1 FROM "Tag" t WHERE t."name" = 'spam');
UPDATE "Tag" SET "name" = 'social' WHERE "system" = 1 AND "name" = 'recruiter-outreach' AND NOT EXISTS (SELECT 1 FROM "Tag" t WHERE t."name" = 'social');
UPDATE "Tag" SET "name" = 'newsletter' WHERE "system" = 1 AND "name" = 'placement-cell' AND NOT EXISTS (SELECT 1 FROM "Tag" t WHERE t."name" = 'newsletter');
UPDATE "Tag" SET "name" = 'promotion' WHERE "system" = 1 AND "name" = 'job-alert' AND NOT EXISTS (SELECT 1 FROM "Tag" t WHERE t."name" = 'promotion');
