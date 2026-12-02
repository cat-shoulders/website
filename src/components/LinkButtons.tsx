const LINKS = [
  { label: "Me", hint: "sayjeyhi.com", url: "https://sayjeyhi.com/" },
  { label: "Talks", hint: "talks.catshoulder.dev", url: "https://talks.catshoulder.dev/" },
  { label: "Github", hint: "github.com", url: "https://github.com/sayjeyhi" },
  { label: "Email", hint: "hi@catshoulder.dev", url: "mailto:hi@catshoulder.dev" },
];

// One wide 3D deck at the bottom of the page: a top face tilted in perspective and a
// front panel split into four sections, one link each. Styles live in index.css (.deck).
const LinkButtons = () => (
  <nav aria-label="Links" className="deck">
    <div className="deck-shadow" aria-hidden />
    <div className="deck-glow" aria-hidden />
    <div className="slab">
      <div className="face top" aria-hidden>
        <span>catshoulder.dev</span>
      </div>
      <ul className="face front">
        {LINKS.map((link) => {
          const external = link.url.startsWith("http");
          return (
            <li key={link.label}>
              <a href={link.url} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
                <b>{link.label}</b>
                <i>{link.hint}</i>
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  </nav>
);

export default LinkButtons;
