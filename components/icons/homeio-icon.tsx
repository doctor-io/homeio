import { cn } from "@/lib/utils";
import { HOMEIO_ICONS, type HomeioIconName } from "@/components/icons/icon-assets";

type HomeioIconProps = {
  name: HomeioIconName;
  size?: number;
  className?: string;
  /** Lift slightly when the surrounding button or link is hovered. */
  lift?: boolean;
};

/** A house-style squircle icon (system apps, places, widgets, quick settings). */
export function HomeioIcon({ name, size = 24, className, lift = false }: HomeioIconProps) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={HOMEIO_ICONS[name]}
      alt=""
      aria-hidden
      width={size}
      height={size}
      draggable={false}
      className={cn("shrink-0 select-none", lift && "homeio-lift", className)}
    />
  );
}

type AppTileProps = {
  src: string | null | undefined;
  /** Outer squircle size in px; the logo takes about two thirds of it. */
  size?: number;
  className?: string;
  lift?: boolean;
  fallback?: React.ReactNode;
  /** The logo failed to load; the caller can switch to the fallback. */
  onError?: () => void;
};

/** A third-party app logo on the white squircle every app gets, in both themes. */
export function AppTile({ src, size = 46, className, lift = false, fallback, onError }: AppTileProps) {
  const logo = Math.round(size * 0.65);
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center bg-white shadow-[0_1px_4px_rgba(0,0,0,0.16)]",
        className,
      )}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          aria-hidden
          draggable={false}
          className={cn("object-contain", lift && "homeio-lift")}
          style={{ width: logo, height: logo }}
          onError={onError}
        />
      ) : (
        // An app without a known logo still gets a tile, not a blank square.
        (fallback ?? <HomeioIcon name="apps" size={logo} />)
      )}
    </span>
  );
}
