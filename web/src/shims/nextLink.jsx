import { Link as RouterLink } from "react-router-dom";

// Stand-in for next/link: renders a plain <a> for external/mailto targets and
// a router Link otherwise. Next's prefetch prop is accepted and ignored.
export default function Link({ href, children, prefetch, replace, scroll, shallow, locale, ...props }) {
  const target = href ?? "#";
  if (/^(https?:|mailto:|tel:|#|data:)/i.test(target)) {
    return (
      <a href={target} {...props}>
        {children}
      </a>
    );
  }
  return (
    <RouterLink
      to={target}
      replace={replace}
      {...props}
    >
      {children}
    </RouterLink>
  );
}
