// Lecture d'un en-tête sans tenir compte de la casse de son nom (Content-Length, content-length...).
export const findHeader = (headers: Record<string, string>, name: string): string | undefined => {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) {
      return value;
    }
  }
  return undefined;
};
