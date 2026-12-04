CREATE TABLE catalog_revision (
 id integer PRIMARY KEY CHECK(id=1),
 version bigint NOT NULL DEFAULT 0
);
INSERT INTO catalog_revision(id) VALUES(1);

CREATE FUNCTION bump_catalog_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE catalog_revision SET version=version+1 WHERE id=1;
 RETURN NULL;
END $$;

CREATE TRIGGER books_catalog_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON books
 FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_revision();
CREATE TRIGGER copies_catalog_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON copies
 FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_revision();
CREATE TRIGGER withdrawals_catalog_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON withdrawals
 FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_revision();
CREATE TRIGGER loans_catalog_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON loans
 FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_revision();
CREATE TRIGGER reservations_catalog_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON reservations
 FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_revision();

CREATE INDEX loans_reader_history ON loans(user_id,id DESC);
