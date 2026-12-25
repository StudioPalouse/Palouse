const PATHS = {
  clock: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5v5l4 2",
  star: "m12 2 3 7h7l-6 4 2 7-6-4-6 4 2-7-6-4h7z",
};
export const icon = (name: keyof typeof PATHS) => `<svg viewBox="0 0 24 24"><path d="${PATHS[name]}"/></svg>`;
