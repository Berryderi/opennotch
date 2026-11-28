type BigNumberProps = { value: string | number; label: string };

/** One projector-sized stat. `value` is rendered as given (format it before passing). */
export default function BigNumber({ value, label }: BigNumberProps) {
  return (
    <div className="ui-bignumber">
      <span className="ui-bignumber__value">{value}</span>
      <span className="ui-bignumber__label">{label}</span>
    </div>
  );
}
