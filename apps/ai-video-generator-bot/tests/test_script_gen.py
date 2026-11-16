import pytest
from src.services.script_gen import ScriptGeneratorService, VideoScript, Scene, SIESTA_CATEGORIES
from src.bot.keyboards.inline import get_categories_keyboard

@pytest.mark.asyncio
async def test_fallback_script():
    service = ScriptGeneratorService(api_key="")
    script = await service.generate_script("Bermuda Triangle")

    assert isinstance(script, VideoScript)
    assert "Bermuda Triangle" in script.title or "Bermuda Triangle" in script.topic
    assert len(script.scenes) >= 5
    assert all(isinstance(s, Scene) for s in script.scenes)
    assert all(s.voiceover_text for s in script.scenes)
    assert all(s.visual_prompt for s in script.scenes)

def test_random_topic():
    service = ScriptGeneratorService(api_key="")
    t1 = service.get_random_trending_topic()
    assert isinstance(t1, str)
    assert len(t1) > 5

def test_five_daily_slots_use_distinct_categories():
    service = ScriptGeneratorService(api_key="")
    for day in [1, 10, 100, 313]:
        # Slots 0..4 (Shorts) + Slot 5 (Long-Form) = 6 distinct categories per day
        categories_for_day = [
            service.get_rotated_case_prompt(slot_index=slot, day_of_year=day)["category"]
            for slot in range(6)
        ]
        assert len(set(categories_for_day)) == 6

def test_new_pop_culture_categories_exist():
    assert len(SIESTA_CATEGORIES) == 18
    new_cats = [
        "Anime Lore & Mysteries",
        "Video Game Mysteries & Glitches",
        "Music & Sound Enigmas"
    ]
    for cat in new_cats:
        assert cat in SIESTA_CATEGORIES
        assert len(SIESTA_CATEGORIES[cat]["angles"]) >= 5
        assert len(SIESTA_CATEGORIES[cat]["description"]) > 10

def test_categories_keyboard_length():
    kb = get_categories_keyboard()
    # 18 categories arranged in 2 columns = 9 rows of category buttons + 1 navigation row
    assert len(kb.inline_keyboard) == 10

def test_fallback_longform_script():
    service = ScriptGeneratorService(api_key="")
    script = service._get_fallback_longform_script("Antikythera Mechanism")
    assert len(script.scenes) == 15
    assert "#shorts" not in script.title.lower()
    assert all("short" not in t.lower() for t in script.tags)
