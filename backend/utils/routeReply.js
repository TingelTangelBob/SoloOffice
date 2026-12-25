/** Verbindet eine Dienstfunktion mit einer Route. Fachliche Fehler (4xx) gehen mit ihrem Text zurück, alles andere an den zentralen Fehlerbehandler. */
export const reply = (work, status = 200) => async (req, res, next) => {
  try {
    const result = await work(req, res);
    if (status === 204) return res.status(204).send();
    return res.status(status).json(result);
  } catch (error) {
    if (error.statusCode >= 400 && error.statusCode < 500) return res.status(error.statusCode).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    return next(error);
  }
};
