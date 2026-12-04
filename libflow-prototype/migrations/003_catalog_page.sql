CREATE INDEX catalog_title_order ON books(title,id);
CREATE INDEX catalog_author_order ON books(author,id);
CREATE INDEX catalog_cover_candidates ON book_details(book_id) WHERE cover LIKE 'data:image/webp;base64,%';
