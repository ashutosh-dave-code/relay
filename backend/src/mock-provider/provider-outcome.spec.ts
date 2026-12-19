import { outcomeForRoll } from './provider-outcome.js';

describe('Mock-provider outcomes', () => {
  it('allocates the required 70/10/10/10 distribution', () => {
    const outcomes = Array.from({ length: 100 }, (_, roll) =>
      outcomeForRoll(roll),
    );
    expect(outcomes.filter((outcome) => outcome === 'accepted')).toHaveLength(
      70,
    );
    expect(outcomes.filter((outcome) => outcome === 'throttled')).toHaveLength(
      10,
    );
    expect(outcomes.filter((outcome) => outcome === 'failed')).toHaveLength(10);
    expect(outcomes.filter((outcome) => outcome === 'delayed')).toHaveLength(
      10,
    );
  });
});
