-- Consent-free page counts: day, public path and external referrer domain only. No identifier.
CREATE TABLE pageviews (day TEXT NOT NULL, path TEXT NOT NULL, referrer TEXT NOT NULL DEFAULT '', views INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, path, referrer));
