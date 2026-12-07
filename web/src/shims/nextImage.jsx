// Stand-in for next/image: plain <img> with the same props Next accepted.
// Unoptimized rendering matches the Next deployment config
// (next.config.mjs images.unoptimized = true), so no behaviour changes.
export default function Image({
  src,
  alt = "",
  width,
  height,
  fill,
  sizes,
  priority,
  loading,
  quality,
  placeholder,
  blurDataURL,
  unoptimized,
  ...props
}) {
  const resolvedLoading = loading ?? (priority ? "eager" : "lazy");
  const style = fill ? { objectFit: "cover", width: "100%", height: "100%", ...props.style } : props.style;
  return (
    <img
      src={typeof src === "string" ? src : src?.src ?? ""}
      alt={alt}
      width={fill ? undefined : width}
      height={fill ? undefined : height}
      sizes={sizes}
      loading={resolvedLoading}
      {...props}
      style={style}
    />
  );
}
