'use strict';

const { Router } = require('express');
const { query } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { HttpError, asyncHandler } = require('../utils/errors');
const { parseCategoryBody, parseId } = require('../utils/validation');

const router = Router();

const COLUMNS = 'id, name, color';

/** Everyone who is signed in needs the list: it tells them which colour each event is drawn in. */
router.get(
  '/',
  requireAuth(),
  asyncHandler(async (req, res) => {
    res.json(await query(`SELECT ${COLUMNS} FROM categories ORDER BY lower(name), id`));
  }),
);

/** The unique indexes guarantee one colour per category and one category per name. */
function explainConflict(err) {
  if (err.code !== '23505') throw err;
  if (String(err.constraint).includes('color')) {
    throw new HttpError(409, 'That colour is already used by another category. Pick a different one.');
  }
  throw new HttpError(409, 'A category with this name already exists.');
}

router.post(
  '/',
  requireAuth('admin'),
  asyncHandler(async (req, res) => {
    const { name, color } = parseCategoryBody(req.body);
    try {
      const [created] = await query(
        `INSERT INTO categories (name, color) VALUES ($1, $2) RETURNING ${COLUMNS}`,
        [name, color],
      );
      res.status(201).json(created);
    } catch (err) {
      explainConflict(err);
    }
  }),
);

router.put(
  '/:id',
  requireAuth('admin'),
  asyncHandler(async (req, res) => {
    const { name, color } = parseCategoryBody(req.body);
    try {
      const [updated] = await query(
        `UPDATE categories SET name = $2, color = $3 WHERE id = $1 RETURNING ${COLUMNS}`,
        [parseId(req.params.id), name, color],
      );
      if (!updated) throw new HttpError(404, 'Category not found');
      res.json(updated);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      explainConflict(err);
    }
  }),
);

// Events keep existing; they just lose their colour (category_id becomes NULL).
router.delete(
  '/:id',
  requireAuth('admin'),
  asyncHandler(async (req, res) => {
    await query('DELETE FROM categories WHERE id = $1', [parseId(req.params.id)]);
    res.sendStatus(204);
  }),
);

module.exports = router;
