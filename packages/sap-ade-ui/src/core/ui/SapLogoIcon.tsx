import { useId } from "react";

export function SapLogoIcon({
  className = "size-4 shrink-0",
}: {
  readonly className?: string | undefined;
}) {
  const maskId = useId();
  return (
    <svg aria-hidden="true" className={className} fill="currentColor" viewBox="0 0 24 24">
      <defs>
        <mask id={maskId}>
          <rect fill="white" height="24" width="24" />
          <path
            d="M7 8.3H3.7C3.1 8.3 2.8 8.7 2.8 9.2V11.4C2.8 12.1 3.2 12.6 3.9 12.6H5.4V14.2H2.8V15.7H6.1C6.7 15.7 7 15.3 7 14.8V12.5C7 11.8 6.6 11.3 5.9 11.3H4.4V9.8H7V8.3Z"
            fill="black"
          />
          <path d="M9.6 8.3H11.2L12.9 15.7H11.3L11 14.2H9.8L9.5 15.7H7.9L9.6 8.3Z" fill="black" />
          <path d="M10.4 10.1L11 12.9H9.8L10.4 10.1Z" fill="white" />
          <path
            d="M13.7 8.3H16.5C17.5 8.3 18.1 9 18.1 10.55C18.1 12.1 17.5 12.8 16.5 12.8H15.3V15.7H13.7V8.3Z"
            fill="black"
          />
          <path
            d="M15.3 9.7H16.2C16.55 9.7 16.7 10 16.7 10.55C16.7 11.1 16.55 11.4 16.2 11.4H15.3V9.7Z"
            fill="white"
          />
        </mask>
      </defs>
      <path d="M1.5 5.5H22.5L17.2 18.5H1.5V5.5Z" mask={`url(#${maskId})`} />
    </svg>
  );
}
