/** /desk and /desk/* (VoiceOS from your phone) have their own full-screen UI, and so does the /pocketnotch landing page: the hub chrome stays off there. */
export const isDeskPath = (pathname: string | null) =>
  pathname === "/desk" || !!pathname?.startsWith("/desk/") || pathname === "/pocketnotch";
