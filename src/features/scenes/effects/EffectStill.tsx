import { useId } from "react";
import type { Swatch } from "./catalogue";
import type { VisualKind } from "../visual-presets";

// A small, deliberately static sample. No campaign artwork, canvas,
// shader contexts, media decodes or animation loops in the result grid.
export function EffectStill({
  kind,
  color = "#e99c44",
  swatches,
}: {
  kind?: VisualKind;
  color?: string;
  swatches?: Swatch[];
}) {
  const key = useId().replaceAll(":", "");
  const sky = key + "sky",
    moon = key + "moon",
    pine = key + "tree";
  const layers: Swatch[] =
    kind === "atmosphere"
      ? (swatches ?? [["glow", color]])
      : kind === "mist"
        ? [["mist", color]]
        : [];
  const warm =
    layers.some(([symbol]) => symbol === "leaf" || symbol === "glow") ||
    kind === "edge" ||
    kind === "portrait";
  const wild =
    kind === "waves" ||
    kind === "rain" ||
    kind === "thunder" ||
    kind === "mist";
  const bright = kind === "title" || kind === "focus" || kind === "image";
  const ink = warm ? "#221719" : wild ? "#0d222f" : "#131d2b";
  const glint = warm ? "#ffce88" : wild ? "#d6effd" : "#ffe4b0";
  return (
    <svg
      aria-hidden="true"
      className="absolute inset-0 size-full"
      viewBox="0 0 240 126"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id={sky} x2="0" y2="1">
          <stop stopColor={warm ? "#492838" : wild ? "#183247" : "#25385a"} />
          <stop
            offset=".68"
            stopColor={
              warm
                ? "#ed9857"
                : wild
                  ? "#75a3b4"
                  : bright
                    ? "#c19280"
                    : "#8399b8"
            }
          />
          <stop offset="1" stopColor={ink} />
        </linearGradient>
        <radialGradient id={moon}>
          <stop stopColor={glint} stopOpacity=".85" />
          <stop offset="1" stopColor={glint} stopOpacity="0" />
        </radialGradient>
        <path
          id={pine}
          d="M0 0 -6 16 -3 14 -9 23 -5 21 -12 32 -8 30 -15 41 -3 38 -2 46 2 46 3 38 15 41 8 30 12 32 5 21 9 23 3 14 6 16Z"
        />
      </defs>
      <path fill={"url(#" + sky + ")"} d="M0 0H240V126H0Z" />
      <circle
        cx="169"
        cy="40"
        r="55"
        fill={"url(#" + moon + ")"}
        opacity=".6"
      />
      <circle
        cx="169"
        cy="40"
        r="16"
        fill={glint}
        opacity={wild ? 0.62 : 0.92}
      />
      <path
        d="M0 52 16 47 38 55 67 37 100 58 131 46 156 60 201 33 240 56V113H0Z"
        fill={ink}
        opacity=".3"
      />
      <path
        d="M0 46 25 66 53 58 78 69 101 60 126 71 155 66 182 74 219 52 240 59V111H0Z"
        fill={ink}
        opacity=".46"
      />
      <path
        fill={ink}
        d="M0 84Q33 76 63 83T125 81L171 90 209 78 240 75V126H0Z"
      />
      <path
        d="M0 95Q110 89 240 94V126H0Z"
        fill={"url(#" + sky + ")"}
        opacity=".57"
      />
      <path
        stroke={glint}
        opacity=".42"
        d="M165 97h8m-12 3h18m-15 4h8m4 3h-16m-4 4h22m-13 4h6"
      />
      <g fill={ink}>
        <path d="M91 83V59H88L97 43 105 59H102V69H110V45H107L118 24 129 45H126V62H133V55H130L138 41 146 55H143V86Z" />
        <path d="M117 26V15L131 18 118 21" stroke={ink} fill={color} />
        <path d="M0 100 38 109 85 122 100 126H0ZM240 94 210 107 181 118 166 126H240Z" />
        {[0, 14, 31, 48, 190, 206, 222, 237].map((x, i) => (
          <use
            key={x}
            href={"#" + pine}
            transform={
              "translate(" +
              x +
              " " +
              [33, 50, 67, 82, 88, 76, 58, 39][i] +
              ") scale(" +
              [1.9, 1.55, 1.12, 0.76, 0.7, 1.04, 1.28, 1.7][i] +
              ")"
            }
          />
        ))}
      </g>
      <path
        d="M116 51h3v8h-3zm-20 13h2v5h-2zm40-3h2v5h-2zm-25 21V73a5 5 0 0 1 10 0v9Z"
        fill="#ffc574"
      />
      {(kind === "focus" || kind === "highlight") && (
        <g fill="none" stroke={color} strokeWidth="2.5">
          <circle cx="118" cy="60" r="33" />
          <circle cx="118" cy="60" r="38" opacity=".45" />
          {kind === "highlight" && (
            <path
              fill={color}
              d="M119 73Q100 53 110 46a13 13 0 0 1 18 0Q138 53 119 73"
            />
          )}
        </g>
      )}
      {kind === "title" && (
        <g textAnchor="middle">
          <path d="M37 69H203V107H37Z" fill="#101622" opacity=".9" />
          <path stroke={color} d="M49 72H191M49 104H191" />
          <text
            x="120"
            y="94"
            fontFamily="Georgia,serif"
            fontSize="18"
            fill="#fff5dd"
            letterSpacing="1.5"
          >
            Nightfall
          </text>
        </g>
      )}
      {kind === "edge" && (
        <g stroke={color} fill="none">
          <path strokeWidth="10" d="M0 0H240V126H0Z" />
          <g transform="translate(-35 6)">
            <circle cx="196" cy="37" r="20" fill={ink} strokeWidth="2" />
            <path
              strokeWidth="3"
              strokeLinecap="round"
              d="M186 43V40Q189 40 189 33A7 7 0 0 1 203 33Q203 40 206 40V43ZM194 47H198"
            />
          </g>
        </g>
      )}
      {(kind === "image" || kind === "portrait") && (
        <g stroke={color} strokeWidth="2" fill={ink}>
          <rect x="84" y="16" width="72" height="94" rx="6" />
          {kind === "image" ? (
            <>
              <circle cx="131" cy="43" r="10" fill={glint} stroke="none" />
              <path
                d="M90 88 109 56 122 73 137 60 150 82V102H90Z"
                fill={color}
                opacity=".8"
              />
            </>
          ) : (
            <>
              <circle cx="120" cy="49" r="20" fill={glint} stroke="none" />
              <path
                d="M90 100Q91 73 120 73T150 100Z"
                fill={color}
                stroke="none"
              />
            </>
          )}
        </g>
      )}
      {kind === "thunder" && (
        <path
          d="M154 -3 129 27 138 29 119 55 146 33 144 41 166 13 152 16 170 -5"
          fill={color}
          stroke="#fff"
          strokeWidth="2"
        />
      )}
      {kind === "waves" && (
        <g stroke={color} strokeWidth="2.5" fill="#1b4e60">
          <path d="M-5 76Q50 100 108 73T249 71V130H-5Z" />
          <path d="M-5 94Q50 122 130 97T249 98V130H-5Z" fill="#113448" />
        </g>
      )}
      {kind === "rain" &&
        Array.from({ length: 52 }, (_, i) => (
          <path
            key={i}
            stroke={color}
            strokeWidth={i % 3 === 0 ? 1.7 : 1}
            opacity={i % 2 ? 0.52 : 0.35}
            d={
              "M" + ((i * 89) % 254) + " " + (((i * 37) % 144) - 14) + "l-7 18"
            }
          />
        ))}
      {layers.map((swatch, index) => (
        <SampleLayer
          key={index}
          swatch={swatch}
          index={index}
          count={Math.ceil(38 / layers.length)}
        />
      ))}
    </svg>
  );
}

function SampleLayer({
  swatch: [symbol, color],
  index,
  count,
}: {
  swatch: Swatch;
  index: number;
  count: number;
}) {
  const id = useId().replaceAll(":", "");
  if (symbol === "mist")
    return (
      <g data-sample={symbol} fill={"url(#" + id + ")"}>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor={color} stopOpacity="0" />
          <stop offset=".7" stopColor={color} stopOpacity=".75" />
          <stop offset="1" stopColor={color} stopOpacity=".2" />
        </linearGradient>
        <path d="M0 43 Q87 24 240 50V126H0Z" />
        <path d="M0 75 Q130 32 240 60V126H0Z" />
      </g>
    );
  if (symbol === "vignette")
    return (
      <g data-sample={symbol}>
        <radialGradient id={id} r=".68">
          <stop offset=".4" stopColor={color} stopOpacity="0" />
          <stop offset="1" stopColor={color} stopOpacity=".95" />
        </radialGradient>
        <path d="M0 0H240V126H0Z" fill={"url(#" + id + ")"} />
      </g>
    );
  if (symbol === "artwork")
    return (
      <g data-sample={symbol} stroke={color} strokeWidth="2" fill="#131d2b">
        <rect x="94" y="40" width="52" height="42" rx="4" />
        <circle cx="130" cy="52" r="4" fill={color} />
        <path d="m98 75 14-21 10 13 8-6 11 14Z" fill={color} />
      </g>
    );
  return (
    <g data-sample={symbol} fill={color}>
      {Array.from({ length: count }, (_, i) => {
        const x = ((i * 91 + i * i * 43 + index * 53) % 235) + 3,
          y = ((i * 47 + i * i * 17 + index * 29) % 123) + 2;
        return symbol === "leaf" ? (
          <path
            key={i}
            d="M0 -7Q8 0 0 7Q-6 0 0 -7"
            transform={"translate(" + x + " " + y + ") rotate(" + i * 37 + ")"}
          />
        ) : (
          <g key={i} opacity={0.45 + (i % 6) / 11}>
            {symbol === "glow" && (
              <circle cx={x} cy={y} r={5 + (i % 3)} opacity=".18" />
            )}
            <circle cx={x} cy={y} r={1 + (i % 4) * 0.72} />
          </g>
        );
      })}
    </g>
  );
}
