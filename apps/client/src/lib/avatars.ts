export type Avatar = {
  id: string;
  name: string;
};

/** Fotos de perfil disponibles (archivos reales en assets/profile-photos). */
export const AVATARS: Avatar[] = [
  { id: "brocoli-enfadado.jpg", name: "Brócoli Enfadado" },
  { id: "Capibara-rey.png", name: "Capibara Rey" },
  { id: "criminal-cat.jpg", name: "Gato Criminal" },
  { id: "llama-fachera.jpeg", name: "Llama Fachera" },
  { id: "mapache-sospechoso.png", name: "Mapache Sospechoso" },
  { id: "pinguino-empresario.jpg", name: "Pingüino Empresario" },
  { id: "rana-dj.png", name: "Rana DJ" },
  { id: "tburon-gamer.jpg", name: "Tiburón Gamer" },
];

export const DEFAULT_AVATAR = AVATARS[0].id;

/** URL pública del avatar (Vite sirve assets/ como publicDir). */
export function avatarUrl(id: string): string {
  return `/profile-photos/${id}`;
}
