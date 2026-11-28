/** /desk and /desk/* (VoiceOS from your phone) have their own full-screen UI: the hub chrome stays off there. */
export const isDeskPath = (pathname: string | null) => pathname === "/desk" || !!pathname?.startsWith("/desk/");
