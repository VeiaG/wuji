/**
 * Межі публічних REST-читань. Спільні для плагіна `public-read-clamp` і клієнтського коду:
 * клієнт має просити не більше, ніж віддасть сервер, інакше список тихо обріжеться.
 */

/** Документів за один запит, якщо для колекції не задано іншого */
export const PUBLIC_READ_MAX_LIMIT = 100

/** Рівнів populate. Збігається з `defaultDepth`, більшого сайт ніде не просить */
export const PUBLIC_READ_MAX_DEPTH = 2

/** Зміст книги: усі розділи одним запитом, але лише без тексту (`content`) */
export const CHAPTER_LIST_MAX_LIMIT = 10_000

/** Власний прогрес і закладки на сторінці акаунта */
export const USER_LIST_MAX_LIMIT = 1000

/** Жанри для фільтра каталогу */
export const GENRES_MAX_LIMIT = 200
