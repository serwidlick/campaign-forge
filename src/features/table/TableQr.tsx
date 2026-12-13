import QRCode from "qrcode";
import { useEffect, useState } from "react";

export function TableQr({ url, alt }: { url: string; alt: string }) {
  const [qr, setQr] = useState<{ url: string; data: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(url, {
      margin: 1,
      width: 168,
      color: { dark: "#eceef2", light: "#15171d" },
    })
      .then((data) => {
        if (!cancelled) setQr({ url, data });
      })
      .catch(() => {
        /* The address is still shown. */
      });
    return () => {
      cancelled = true;
    };
  }, [url]);
  return qr?.url === url ? (
    <img
      src={qr.data}
      alt={alt}
      width={168}
      height={168}
      className="rounded-md"
    />
  ) : null;
}
