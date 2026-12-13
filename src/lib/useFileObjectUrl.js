import { useEffect, useState } from "react";
import { fetchObjectUrl } from "./api";

/**
 * Load an uploaded image (logo, photo) as an object URL. Files need the staff
 * token, so a plain <img src> can't fetch them. Returns { src, failed }.
 */
export function useFileObjectUrl(fileId) {
  const [state, setState] = useState({ fileId: null, src: null, failed: false });

  useEffect(() => {
    if (!fileId) return undefined;
    let url;
    let cancelled = false;
    fetchObjectUrl(`/api/admin/files/${fileId}?inline=1`)
      .then((objectUrl) => {
        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        url = objectUrl;
        setState({ fileId, src: objectUrl, failed: false });
      })
      .catch(() => {
        if (!cancelled) setState({ fileId, src: null, failed: true });
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [fileId]);

  return state.fileId === fileId ? state : { src: null, failed: false };
}
