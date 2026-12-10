-- Defer loaner cleanup until the pledged row has been deleted. BEFORE DELETE
-- could delete a sibling row already being removed by a character/group cascade.
DROP TRIGGER trigger_remove_loaner_ships ON public.character_ships;
CREATE TRIGGER trigger_remove_loaner_ships
AFTER DELETE ON public.character_ships
FOR EACH ROW EXECUTE FUNCTION public.remove_loaner_ships_for_pledge();
