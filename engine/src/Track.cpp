#include "hdj/Track.h"

#include <cmath>

namespace hdj {

namespace {
double besselI0(double x) {
    double sum = 1.0, term = 1.0;
    const double q = x * x * 0.25;
    for (int k = 1; k < 40; ++k) {
        term *= q / double(k * k);
        sum += term;
        if (term < 1e-12 * sum) break;
    }
    return sum;
}
}  // namespace

SincInterpolator::SincInterpolator() {
    const double cutoff = 0.94;  // fraction of Nyquist kept (anti-imaging margin)
    const double beta = 7.0;
    const double half = kTaps / 2.0;
    const double i0b = besselI0(beta);
    for (int p = 0; p <= kPhases; ++p) {
        const double frac = double(p) / kPhases;
        double sum = 0.0;
        double row[kTaps];
        for (int k = 0; k < kTaps; ++k) {
            const double x = double(k - 3) - frac;  // tap offset relative to read position
            const double px = M_PI * x * cutoff;
            const double sinc = std::fabs(x) < 1e-9 ? 1.0 : std::sin(px) / px;
            const double r = x / half;
            const double w = std::fabs(r) >= 1.0 ? 0.0 : besselI0(beta * std::sqrt(1.0 - r * r)) / i0b;
            row[k] = sinc * w;
            sum += row[k];
        }
        // Normalise DC gain to exactly 1 for every phase.
        for (int k = 0; k < kTaps; ++k) table_[p][k] = float(row[k] / sum);
    }
}

const SincInterpolator &sincInterpolator() {
    static const SincInterpolator instance;
    return instance;
}

}  // namespace hdj
