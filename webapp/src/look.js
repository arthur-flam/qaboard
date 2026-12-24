// The server's look: its colors and fonts, chosen by its admins (web.look). "classic" is QA-Board's, the others are in
// looks.css, under <html data-look="...">. Apart from the theme (theme.js), that each person chooses: a look has a
// light and a dark theme.
// It comes with the site's configuration, after the first paint: we save it, and index.html and files.html apply the
// saved one at once. The file browser doesn't ask for the configuration, it only has the saved one.
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { siteConfigQuery } from "./api/queries";

const storage_key = 'qaboard-look';

export const applyLook = look => {
  const root = document.documentElement;
  const other = look && look !== 'classic';
  if (other) root.dataset.look = look;
  else delete root.dataset.look;
  try {
    if (other) localStorage.setItem(storage_key, look);
    else localStorage.removeItem(storage_key);
  } catch { /* without storage, the look shows once we have the configuration */ }
};

// Rendered once near the root of the app. While the server doesn't answer, the saved look stays
export const LookSync = () => {
  const { data: config } = useQuery(siteConfigQuery);
  const look = config && (config.look ?? 'classic');
  useEffect(() => { if (look) applyLook(look); }, [look]);
  return null;
};
